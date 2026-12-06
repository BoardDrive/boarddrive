import { NextRequest, NextResponse } from "next/server";
import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import { meetings, minutesFeedback } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { requireAiQuota } from "@/lib/ai-quota";
import { aiActorFor, type AiActor } from "@/lib/ai-privacy";
import { getTenantId } from "@/lib/tenant";
import { minutesReviewWorkflow } from "@/ee";
import { ExportedMinutesUnreadableError } from "@/lib/minutes/exported-doc";
import type {
  MinutesFinding,
  MinutesFindingSeverity,
  MinutesReviewAck,
} from "@/lib/minutes-review-types";

/**
 * Held open for the whole generation, like the agenda review's own route —
 * findings stream out as the model produces them rather than landing all at
 * once behind a spinner.
 */
export const maxDuration = 300;

/**
 * SUPERUSER and PLATFORM_ADMIN only, matching the minutes editor page itself
 * (`ALLOWED_ROLES` in meetings/[id]/minutes-review/page.tsx). ADMIN can read
 * the AI notes but cannot open the draft this review is about, so it has no
 * business asking for a reading of one.
 */
async function authorize() {
  const auth = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in auth) return { error: auth.response };

  const tenantId = await getTenantId();
  if (!tenantId) {
    return {
      error: NextResponse.json({ error: "Tenant context missing" }, { status: 400 }),
    };
  }

  return {
    ok: true as const,
    tenantId,
    db: await getTenantDb(tenantId),
    actor: aiActorFor(auth.user),
  };
}

/**
 * 403 unless this district may use the minutes review on this meeting. The
 * meeting matters on FREE, whose trial covers its released meeting only.
 */
function gateMinutesReview(meetingId: string) {
  return requireFeature("aiMinutesReviewEnabled", { meetingId });
}

/** The stored review in the shape the drawer consumes, or null if none. */
async function loadReview(db: TenantDatabase, meetingId: string) {
  const row = await db.query.minutesFeedback.findFirst({
    where: eq(minutesFeedback.meetingId, meetingId),
  });
  if (!row) return null;
  return {
    meetingId: row.meetingId,
    content: row.content,
    acks: Array.isArray(row.acks) ? row.acks : [],
    model: row.model,
    generatedAt: row.generatedAt.toISOString(),
  };
}

async function meetingExists(db: TenantDatabase, meetingId: string): Promise<boolean> {
  const row = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { id: true },
  });
  return row != null;
}

// GET /api/meetings/[id]/minutes-review — the stored review, if there is one.
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize();
  if ("error" in result) return result.error;

  // The gate is a settings read and the row read does not depend on it, so the
  // two go together rather than one behind the other — same reasoning as the
  // agenda review's route. The gate is still applied before anything returns.
  const [gate, data] = await Promise.all([gateMinutesReview(id), loadReview(result.db, id)]);
  if (gate) return gate;

  return NextResponse.json({ data });
}

const NO_RESULT_ERROR = "Could not check the draft minutes. Please try again.";
const NOT_LOADED_ERROR = "The review was generated but could not be loaded.";

/**
 * The minutes are in Google and the Doc could not be read. Not a server fault and not a retry: the
 * message names what to fix. Reviewing the frozen rows instead is the one thing
 * this must never do — that is the bug `exported-doc.ts` exists to close.
 */
const EXPORTED_DOC_CODE = "exported-doc-unreadable";

/** The "we will not review this" condition, or null for a real error. */
function refusalMessage(err: unknown): string | null {
  if (err instanceof ExportedMinutesUnreadableError) return err.message;
  return null;
}

/**
 * Server-sent events for the streaming client.
 *
 * Errors arrive as an `error` event rather than a status code: by the time
 * generation fails the 200 and the headers are long gone. The final `done`
 * event carries the stored review, which the drawer renders in place of its
 * provisional list — so a stream that dies mid-run degrades to "nothing was
 * saved", never to a half-review presented as complete.
 */
function streamReview(
  meetingId: string,
  tenantId: string,
  db: TenantDatabase,
  existingAcks: MinutesReviewAck[],
  actor: AiActor
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: string, data: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          // Client hung up. Generation continues to completion so the review
          // still lands in the database and the next open picks it up.
          open = false;
        }
      };

      try {
        send("start", { acks: existingAcks });

        const generated = await minutesReviewWorkflow(
          { meetingId, tenantId, actor },
          { onFinding: (finding: MinutesFinding) => send("finding", finding) }
        );
        if (!generated) {
          send("error", { error: NO_RESULT_ERROR });
          return;
        }

        const data = await loadReview(db, meetingId);
        if (!data) {
          send("error", { error: NOT_LOADED_ERROR });
          return;
        }
        send("done", { data });
      } catch (err) {
        const refusal = refusalMessage(err);
        if (refusal) {
          send("error", { error: refusal, code: EXPORTED_DOC_CODE });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        console.error("[/api/meetings/[id]/minutes-review] generation error:", message);
        send("error", { error: message });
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
      "Cache-Control": "no-cache, no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

// POST /api/meetings/[id]/minutes-review — check the draft against AI Minutes
// when there are any, and for spelling and grammar alone when there are not.
// Streams findings as SSE when the client asks for it; otherwise returns the
// completed review as JSON.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize();
  if ("error" in result) return result.error;

  const [gate, exists, existing] = await Promise.all([
    gateMinutesReview(id),
    meetingExists(result.db, id),
    loadReview(result.db, id),
  ]);
  if (gate) return gate;
  if (!exists) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });

  const quota = await requireAiQuota();
  if (quota) return quota;

  if (request.headers.get("accept")?.includes("text/event-stream")) {
    return streamReview(id, result.tenantId, result.db, existing?.acks ?? [], result.actor);
  }

  try {
    const generated = await minutesReviewWorkflow({
      meetingId: id,
      tenantId: result.tenantId,
      actor: result.actor,
    });
    if (!generated) {
      return NextResponse.json({ error: NO_RESULT_ERROR }, { status: 502 });
    }

    const data = await loadReview(result.db, id);
    if (!data) {
      console.error(`[/api/meetings/[id]/minutes-review] meeting ${id}: review generated but could not be loaded`);
      return NextResponse.json({ error: NOT_LOADED_ERROR }, { status: 500 });
    }

    return NextResponse.json({ data });
  } catch (err) {
    const refusal = refusalMessage(err);
    if (refusal) {
      return NextResponse.json(
        { error: refusal, code: EXPORTED_DOC_CODE },
        { status: 409 }
      );
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error("[/api/meetings/[id]/minutes-review] generation error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

const ACK_SEVERITIES: readonly MinutesFindingSeverity[] = [
  "critical",
  "warning",
  "suggestion",
];

// PATCH /api/meetings/[id]/minutes-review — acknowledge / un-acknowledge one.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize();
  if ("error" in result) return result.error;

  const gate = await gateMinutesReview(id);
  if (gate) return gate;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const key = body.key;
  const acknowledged = body.acknowledged;
  if (typeof key !== "string" || key.length === 0 || key.length > 200) {
    return NextResponse.json({ error: "Invalid finding key" }, { status: 400 });
  }
  if (typeof acknowledged !== "boolean") {
    return NextResponse.json({ error: "acknowledged must be a boolean" }, { status: 400 });
  }
  const title = typeof body.title === "string" ? body.title.slice(0, 300) : "";
  const severity: MinutesFindingSeverity = ACK_SEVERITIES.includes(
    body.severity as MinutesFindingSeverity
  )
    ? (body.severity as MinutesFindingSeverity)
    : "suggestion";

  const row = await result.db.query.minutesFeedback.findFirst({
    where: eq(minutesFeedback.meetingId, id),
  });
  if (!row) {
    return NextResponse.json(
      { error: "No minutes review exists for this meeting" },
      { status: 404 }
    );
  }

  const current: MinutesReviewAck[] = Array.isArray(row.acks)
    ? (row.acks as MinutesReviewAck[])
    : [];
  const without = current.filter((a) => a.key !== key);
  const acks = acknowledged
    ? [...without, { key, title, severity, acknowledgedAt: new Date().toISOString() }]
    : without;

  await result.db
    .update(minutesFeedback)
    .set({ acks, updatedAt: new Date() })
    .where(eq(minutesFeedback.id, row.id));

  return NextResponse.json({ acks });
}
