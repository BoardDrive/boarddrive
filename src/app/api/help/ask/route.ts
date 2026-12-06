import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { getToolsVisibilityConfig } from "@/lib/tools-config";
import { proEnabled } from "@/lib/config";
import { requireFeature } from "@/lib/features-server";
import { filterTopicsForUser, searchTopics } from "@/lib/help/registry-server";
import { answerHelpQuestion, rankHelpTopics, selectHelpTopics, warmHelpAnswer } from "@/ee";
import type { HelpRanking } from "@/ee";
import type { HelpQuestionContext } from "@/ee";
import {
  countQuestionsToday,
  logQuestion,
  pruneOldQuestions,
  HELP_QUESTIONS_PER_DAY,
} from "@/lib/help/questions";
import type { Role } from "@/lib/types";
import { requireAiQuota } from "@/lib/ai-quota";
import { PhaseTimer, recordWarmUp } from "@/lib/phase-timer";

export const maxDuration = 30;

const MAX_QUESTION_CHARS = 500;
const MAX_HISTORY = 6;
/** Topics sent to the model. The corpus is larger than this, so the cap is
 *  load-bearing: what ranks first is what the model gets to cite. */
const MAX_TOPICS = 40;

interface HistoryTurn {
  role: "user" | "assistant";
  content: string;
}

function parseHistory(raw: unknown): HistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is HistoryTurn =>
        !!t &&
        typeof t === "object" &&
        ((t as HistoryTurn).role === "user" || (t as HistoryTurn).role === "assistant") &&
        typeof (t as HistoryTurn).content === "string"
    )
    .slice(-MAX_HISTORY)
    .map((t) => ({ role: t.role, content: t.content.slice(0, MAX_QUESTION_CHARS) }));
}

/**
 * GET /api/help/ask — warm-up, sent when the user focuses the question box.
 *
 * Help questions are rare, so the first one after a quiet spell or a deploy
 * tends to land on a cold instance and pay for booting it, opening the tenant
 * database and reading settings before any work starts. The user spends a few
 * seconds typing first; this spends them on that setup instead.
 *
 * Same route file on purpose: on Vercel a route can be its own function, and
 * warming a different endpoint could warm a different function (the upload
 * warm-up in /api/drive/ingest makes the same choice).
 *
 * Reads settings and the caller's help corpus and opens the tenant database;
 * never calls a model, never writes, never charges the AI allowance. Signed-in
 * users in a district with the assistant on only, so it cannot be used to spin
 * up instances anonymously. Failures are logged and ignored.
 */
export async function GET() {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const gate = await requireFeature("helpAssistantEnabled");
  if (gate) return gate;

  const started = performance.now();
  const { cold } = recordWarmUp();
  const role = result.user.role as Role;

  const tasks: [string, Promise<unknown>][] = [
    ["settings", warmHelpAnswer()],
    ["tenant-db", countQuestionsToday(result.user.id)],
    [
      "corpus",
      (async () => {
        const plan = await getTenantPlan();
        const tenantId = await getTenantId().catch(() => null);
        const tools = await getToolsVisibilityConfig(tenantId);
        return filterTopicsForUser({ role, isProEnabled: proEnabled(plan), tools });
      })(),
    ],
  ];
  const settled = await Promise.allSettled(tasks.map(([, task]) => task));
  settled.forEach((outcome, i) => {
    if (outcome.status === "rejected") {
      console.warn(`[/api/help/ask] warm-up ${tasks[i][0]} failed (ignored):`, outcome.reason);
    }
  });
  console.log(
    `[/api/help/ask] warm-up instance=${cold ? "cold" : "warm"} ` +
      `${Math.round(performance.now() - started)}ms`
  );
  return new NextResponse(null, { status: 204 });
}

// POST /api/help/ask — answer a help question from the corpus.
//
// The model never sees meeting data: the only content in the prompt is the
// caller's own slice of the static help corpus plus their question. That keeps
// student data out of the AI call by construction rather than by policy.
export async function POST(request: NextRequest) {
  const timer = new PhaseTimer("[/api/help/ask]");
  const result = await requireAuth();
  if ("response" in result) return result.response;

  const gate = await requireFeature("helpAssistantEnabled");
  if (gate) return gate;

  // Charge this district's daily AI allowance. After the auth, plan, and
  // capability gates above so a rejected request never consumes budget.
  const quota = await requireAiQuota();
  if (quota) return quota;
  timer.lap("auth+gates");

  // Still needed below: `plan` feeds the topic-audience filter, `tools` gates
  // which help topics this district can be told about.
  const plan = await getTenantPlan();
  const tenantId = await getTenantId().catch(() => null);
  const tools = await getToolsVisibilityConfig(tenantId);

  // Per-user daily cap. The proxy's limiter is per-IP and per-minute, which
  // stops a burst but not a day's worth of questions from one person.
  const askedToday = await countQuestionsToday(result.user.id);
  if (askedToday >= HELP_QUESTIONS_PER_DAY) {
    return NextResponse.json(
      { error: "You've reached today's help question limit. Browse the guides below instead." },
      { status: 429 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) {
    return NextResponse.json({ error: "question is required" }, { status: 400 });
  }
  if (question.length > MAX_QUESTION_CHARS) {
    return NextResponse.json(
      { error: `question must be ${MAX_QUESTION_CHARS} characters or fewer` },
      { status: 400 }
    );
  }
  const currentPath = typeof body.currentPath === "string" ? body.currentPath.slice(0, 200) : null;

  const role = result.user.role as Role;
  const audience = { role, isProEnabled: proEnabled(plan), tools };
  const visible = await filterTopicsForUser(audience);

  if (visible.length === 0) {
    return NextResponse.json({
      answer: "There are no help guides for your role yet.",
      citedTopicIds: [],
      answered: false,
    });
  }

  // Rank first, then pad with whatever else fits. Ranking decides the order —
  // the model reads the best candidates first — but a thin result set used to
  // mean the model saw three topics and answered "that isn't covered" for a
  // question the fourth one answered. Padding costs prompt budget we have and
  // buys back the near-misses the ranker got wrong.
  //
  // The platform decision model (`aiModelDecision`) scores the
  // whole visible corpus — not the keyword shortlist, because the questions
  // keywords miss are the ones it is there for — and the answering model gets
  // only the guides it is confident about, plus the top keyword hits (see
  // selectHelpTopics). If that call fails, the ranking is null and the
  // list is exactly the keyword order this route always used.
  timer.lap("setup");
  const [ranked, ranking] = await Promise.all([
    searchTopics(question, audience),
    rankHelpTopics({ question, currentPath, topics: visible }),
  ]);
  timer.lap("ranking");
  const { topics, trimmed } = selectHelpTopics(ranking, ranked, visible, MAX_TOPICS);
  console.log(`[/api/help/ask] ${describeRanking(ranking, ranked, topics.length, visible.length, trimmed)}`);

  const fallbackAnswer = {
    answer: "I couldn't generate an answer just now. These guides look relevant — open one below.",
    citedTopicIds: (ranking ? topics : ranked).slice(0, 3).map((t) => t.id),
    answered: false,
  };

  const helpCtx = { question, history: parseHistory(body.history), topics, role, currentPath };

  if (request.headers.get("accept")?.includes("text/event-stream")) {
    return streamHelpAnswer(helpCtx, result.user.id, role, currentPath, fallbackAnswer, timer);
  }

  try {
    const answer = await answerHelpQuestion(helpCtx);
    timer.lap("answer");
    timer.log("json");

    if (!answer) {
      // Fall back to the non-AI path rather than showing an error: keyword
      // results are still a useful answer to "how do I publish".
      await logQuestion({
        userId: result.user.id,
        role,
        question,
        route: currentPath,
        citedTopicIds: fallbackAnswer.citedTopicIds,
        answered: false,
      }).catch((e) => console.error("[/api/help/ask] log failed:", e));
      return NextResponse.json(fallbackAnswer);
    }

    await logQuestion({
      userId: result.user.id,
      role,
      question,
      route: currentPath,
      citedTopicIds: answer.citedTopicIds,
      answered: answer.answered,
    }).catch((e) => console.error("[/api/help/ask] log failed:", e));

    // Opportunistic retention sweep — non-fatal, never blocks the answer.
    pruneOldQuestions().catch((e) => console.error("[/api/help/ask] prune failed:", e));

    return NextResponse.json(answer);
  } catch (err) {
    console.error("[/api/help/ask] failed:", err);
    return NextResponse.json({ error: "Could not answer right now" }, { status: 500 });
  }
}

/**
 * One log line per question saying what the answering model was given and why,
 * so whether the decision model earns its place can be read straight out of
 * the runtime logs. Topic ids and probabilities only — never the question,
 * which is user-typed and can hold anything.
 */
function describeRanking(
  ranking: HelpRanking | null,
  keywordRanked: { id: string }[],
  sent: number,
  visible: number,
  trimmed: boolean
): string {
  const keyword = keywordRanked.slice(0, 3).map((t) => t.id).join(",");
  if (!ranking) return `ranking keyword-only keyword=[${keyword}] sent=${sent}/${visible}`;
  const top = ranking.scored
    .slice(0, 3)
    .map((s) => `${s.id}:${s.p.toFixed(2)}`)
    .join(",");
  return (
    `ranking model=[${top}] none=${ranking.none.toFixed(2)} keyword=[${keyword}] ` +
    `sent=${sent}/${visible}${trimmed ? " trimmed" : ""}`
  );
}

/**
 * Server-sent events for the streaming client.
 *
 * The answer's prose is pushed as it generates so the panel can render it as
 * it reads, rather than showing a spinner for the whole generation — see
 * answerHelpQuestion's onAnswerText. The final `done` event carries the same
 * shape the JSON response would have (including the citations, which only
 * exist once the model has finished), and the client renders that in place of
 * whatever it had streamed. Errors arrive as an `error` event rather than a
 * status code: the 200 and headers are long gone by the time generation fails.
 */
function streamHelpAnswer(
  ctx: HelpQuestionContext,
  userId: string,
  role: Role,
  currentPath: string | null,
  fallback: { answer: string; citedTopicIds: string[]; answered: boolean },
  timer: PhaseTimer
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
          // Client hung up. Generation continues so the log write below still
          // happens even though nothing more can be pushed to the browser.
          open = false;
        }
      };

      try {
        // "first-text" is when the user starts reading — the number the
        // warm-up and the ranking trim exist to bring down.
        let sawText = false;
        const answer = await answerHelpQuestion(ctx, (text) => {
          if (!sawText && text) {
            sawText = true;
            timer.lap("first-text");
          }
          send("delta", { answer: text });
        });
        timer.lap("answer-rest");

        if (!answer) {
          await logQuestion({
            userId,
            role,
            question: ctx.question,
            route: currentPath,
            citedTopicIds: fallback.citedTopicIds,
            answered: false,
          }).catch((e) => console.error("[/api/help/ask] log failed:", e));
          send("done", fallback);
          return;
        }

        await logQuestion({
          userId,
          role,
          question: ctx.question,
          route: currentPath,
          citedTopicIds: answer.citedTopicIds,
          answered: answer.answered,
        }).catch((e) => console.error("[/api/help/ask] log failed:", e));

        pruneOldQuestions().catch((e) => console.error("[/api/help/ask] prune failed:", e));

        send("done", answer);
      } catch (err) {
        console.error("[/api/help/ask] failed:", err);
        send("error", { error: "Could not answer right now" });
      } finally {
        timer.log("stream");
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
