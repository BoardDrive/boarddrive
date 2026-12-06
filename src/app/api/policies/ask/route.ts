/**
 * POST /api/policies/ask
 *
 * Retrieve → expand → answer. Available to every authenticated tenant member.
 * The answer is saved to policy_queries so the left rail can reopen it without
 * re-running retrieval; a save failure never costs the user their answer.
 */
import { NextRequest, NextResponse } from "next/server";
import { policyDocuments, policyQueries } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import {
  retrievePolicyChunks,
  expandToExcerpts,
  answerPolicyQuestion,
  policySearchConfigured,
} from "@/ee";
import type { PolicyAnswer, PolicyExcerpt } from "@/ee";
import { requirePolicyReader } from "@/lib/policies/guard";
import { requireAiQuota } from "@/lib/ai-quota";
import type { TenantDatabase } from "@/lib/db/tenant-db";

const TAG = "[/api/policies/ask]";

export const maxDuration = 120;

const MAX_QUESTION_CHARS = 1_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Short, human-readable title for the history rail. Deterministic — no extra
 * LLM call on the question path.
 */
function deriveTitle(question: string): string {
  const cleaned = question.trim().replace(/\s+/g, " ").replace(/[?.!]+$/, "");
  if (cleaned.length <= 60) return cleaned;
  const slice = cleaned.slice(0, 60);
  const lastSpace = slice.lastIndexOf(" ");
  return (lastSpace > 28 ? slice.slice(0, lastSpace) : slice).trimEnd() + "…";
}

export async function POST(request: NextRequest) {
  const result = await requirePolicyReader();
  if ("response" in result) return result.response;
  const { db, user } = result.ctx;

  const quota = await requireAiQuota();
  if (quota) return quota;

  const body = (await request.json().catch(() => null)) as {
    question?: string;
    documentIds?: unknown;
  } | null;

  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question) {
    return NextResponse.json({ error: "Missing question" }, { status: 400 });
  }
  if (question.length > MAX_QUESTION_CHARS) {
    return NextResponse.json(
      { error: `Question must be ${MAX_QUESTION_CHARS} characters or fewer.` },
      { status: 400 }
    );
  }

  // Retrieval casts these to ::uuid. Without the shape check a malformed id
  // reaches Postgres and comes back as a 502 from the catch-all below, which
  // reads as "the library is broken" rather than "that request was wrong".
  const rawDocumentIds = Array.isArray(body?.documentIds) ? body.documentIds : [];
  const documentIds = rawDocumentIds.filter(
    (id): id is string => typeof id === "string" && UUID_RE.test(id)
  );
  if (documentIds.length !== rawDocumentIds.length) {
    return NextResponse.json({ error: "Invalid documentIds" }, { status: 400 });
  }

  if (!(await policySearchConfigured())) {
    return NextResponse.json(
      {
        error:
          "Library search isn't configured yet — an administrator needs to set the AI Gateway API key in Platform Settings → AI & Integrations.",
      },
      { status: 503 }
    );
  }

  // Nothing indexed yet is a normal empty state, not an error.
  const [ready] = await db
    .select({ id: policyDocuments.id })
    .from(policyDocuments)
    .where(eq(policyDocuments.status, "READY"))
    .limit(1);
  if (!ready) {
    return NextResponse.json(
      {
        error:
          "No documents have finished indexing yet. Upload a policy manual to get started.",
      },
      { status: 409 }
    );
  }

  try {
    const chunks = await retrievePolicyChunks(db, question, { documentIds });
    const excerpts = await expandToExcerpts(db, chunks);

    if (request.headers.get("accept")?.includes("text/event-stream")) {
      return streamPolicyAnswer(question, excerpts, user.tenantId, user.id, db);
    }

    const answer = await answerPolicyQuestion(question, excerpts, {
      tenantId: user.tenantId,
    });

    const { savedId, title } = await saveQuery(db, user.id, question, answer);
    return NextResponse.json({ ...answer, id: savedId, title });
  } catch (err) {
    console.error(`${TAG} failed:`, err);
    return NextResponse.json(
      { error: "Something went wrong searching the library. Please try again." },
      { status: 502 }
    );
  }
}

/** Saves the answer to the history rail. A save failure never costs the user
 *  their answer — it's logged and the caller gets `savedId: null`. */
async function saveQuery(
  db: TenantDatabase,
  userId: string,
  question: string,
  answer: PolicyAnswer
): Promise<{ savedId: string | null; title: string }> {
  const title = deriveTitle(question);
  try {
    const [saved] = await db
      .insert(policyQueries)
      .values({ userId, title, question, result: answer })
      .returning({ id: policyQueries.id });
    return { savedId: saved?.id ?? null, title };
  } catch (err) {
    console.error(`${TAG} history save failed (non-fatal):`, err);
    return { savedId: null, title };
  }
}

/**
 * Server-sent events for the streaming client.
 *
 * The answer's prose is pushed as it generates — see answerPolicyQuestion's
 * onAnswerText — so the panel can render it as it reads instead of showing a
 * spinner for the whole retrieval-plus-generation round trip. The final
 * `done` event carries the same shape the JSON response would have
 * (citations and the saved-history id included, since both only exist once
 * generation and the save have actually finished). Errors arrive as an
 * `error` event rather than a status code: the 200 and headers are long gone
 * by the time generation fails.
 */
function streamPolicyAnswer(
  question: string,
  excerpts: PolicyExcerpt[],
  tenantId: string | null,
  userId: string,
  db: TenantDatabase
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: string, data: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // Client hung up. Generation continues so the history save below
          // still happens even though nothing more can reach the browser.
          open = false;
        }
      };

      try {
        const answer = await answerPolicyQuestion(question, excerpts, {
          tenantId,
          onAnswerText: (text) => send("delta", { answer: text }),
        });

        const { savedId, title } = await saveQuery(db, userId, question, answer);
        send("done", { ...answer, id: savedId, title });
      } catch (err) {
        console.error(`${TAG} failed:`, err);
        send("error", {
          error: "Something went wrong searching the library. Please try again.",
        });
      } finally {
        open = false;
        try {
          controller.close();
        } catch {
          // Already closed by a client disconnect.
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform keeps proxies from buffering the whole body, which would
      // undo the streaming entirely; X-Accel-Buffering says the same to nginx.
      "Cache-Control": "no-cache, no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
