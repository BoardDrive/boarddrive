import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetingFeedback } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { AI_REVIEW_ROLES } from "@/lib/permissions";
import { requireFeature } from "@/lib/features-server";
import { AI_BUCKET, requireAiQuota } from "@/lib/ai-quota";
import { getTenantId } from "@/lib/tenant";
import { meetingFeedbackWorkflow } from "@/ee";
import type {
  FeedbackAck,
  FeedbackFinding,
  FeedbackMeetingDetails,
  FeedbackSeverity,
} from "@/lib/ai-review-types";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { loadFeedback, meetingDetails } from "@/lib/meeting-feedback-data";

/**
 * The review streams (see src/ee/ai/feedback-shared.ts), so this connection is
 * held open for the whole generation rather than the old single blocking call.
 * 120s was already under the 2-3 minutes the generation could take; the split
 * into parallel passes should keep runs well inside this, and the pass budget
 * in openai-compat.ts ends the work before the platform kills the function.
 */
export const maxDuration = 300;

/**
 * Role, tenant, and the tenant handle.
 *
 * The feature gate is deliberately NOT resolved here. It is a settings read,
 * and every caller below has a read of its own to run *alongside* it rather
 * than behind it — opening the panel was spending a serial round trip on the
 * gate before the query the user is actually waiting for had even started.
 * Callers must still apply `gate` before returning anything.
 *
 * The meeting-existence check has moved out for the same reason. Its only job
 * is 404-instead-of-null, which matters when the request is about to spend a
 * model call and not at all when it is a read that can answer "no review yet"
 * on its own. Cross-tenant access is impossible by construction here, so the
 * check was never a security boundary.
 */
async function authorize() {
  const auth = await requireRole(...AI_REVIEW_ROLES);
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
    // Recorded on the disclosure row: the review sends closed-session content
    // as-is, so who asked for it has to be on the log.
    actor: {
      userId: auth.user.id,
      label: auth.user.email ?? auth.user.name ?? auth.user.id,
    },
  };
}

/**
 * 403 unless this district may use the quality review on this meeting. The
 * meeting matters on FREE, whose trial covers its released meeting only.
 */
function gateFeedback(meetingId: string) {
  return requireFeature("aiMeetingFeedbackEnabled", { meetingId });
}

const NOT_FOUND = () =>
  NextResponse.json({ error: "Meeting not found" }, { status: 404 });

// GET /api/meetings/[id]/feedback — fetch existing quality feedback
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize();
  if ("error" in result) return result.error;

  const [gate, data] = await Promise.all([gateFeedback(id), loadFeedback(result.db, id)]);
  if (gate) return gate;

  return NextResponse.json({ data });
}

const NO_RESULT_ERROR = "Could not generate feedback. Please try again.";
const NOT_LOADED_ERROR = "Feedback was generated but could not be loaded.";

/**
 * Server-sent events for the streaming client.
 *
 * A quality review takes long enough that a spinner is the wrong answer, so
 * findings are pushed as the model produces them and the panel fills in from
 * the top. The final `done` event carries the same payload the JSON response
 * would have — the client renders that and discards its provisional list, so
 * a stream that dies mid-run degrades to "nothing was saved", never to a
 * half-review presented as complete.
 *
 * Errors arrive as an `error` event rather than a status code: by the time
 * generation fails the 200 and the headers are long gone.
 */
function streamFeedback(
  meetingId: string,
  tenantId: string,
  db: TenantDatabase,
  existingAcks: FeedbackAck[],
  meeting: FeedbackMeetingDetails,
  actor: { userId: string; label: string }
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
          // Client hung up. Generation continues to completion so the review
          // still lands in the database and the next open picks it up.
          open = false;
        }
      };

      try {
        // Acks up front so the panel can bucket findings into the right tab
        // from the first one, rather than re-sorting when `done` arrives.
        // The meeting details ride along so their tile is on screen from the
        // start of the run, not only once it finishes.
        send("start", { acks: existingAcks, meeting });

        const generated = await meetingFeedbackWorkflow(
          { meetingId, tenantId, actor },
          { onFinding: (finding: FeedbackFinding) => send("finding", finding) }
        );
        if (!generated) {
          send("error", { error: NO_RESULT_ERROR });
          return;
        }

        const data = await loadFeedback(db, meetingId);
        if (!data) {
          send("error", { error: NOT_LOADED_ERROR });
          return;
        }
        send("done", { data });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[/api/meetings/[id]/feedback] generation error:", message);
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
      // no-transform keeps proxies from buffering the whole body, which would
      // undo the streaming entirely; X-Accel-Buffering says the same to nginx.
      "Cache-Control": "no-cache, no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

// POST /api/meetings/[id]/feedback — generate (or regenerate) quality feedback.
// Streams findings as SSE when the client asks for it; otherwise returns the
// completed review as JSON.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize();
  if ("error" in result) return result.error;

  // This path is about to spend a model call, so the meeting really does have
  // to exist. All three reads are independent — the gate, the existence check,
  // and the acks the stream opens with — so they go together.
  const [gate, meeting, existing] = await Promise.all([
    gateFeedback(id),
    meetingDetails(result.db, id),
    loadFeedback(result.db, id),
  ]);
  if (gate) return gate;
  if (!meeting) return NOT_FOUND();

  // Two model passes per review (structure, then wording), one unit each.
  const quota = await requireAiQuota(AI_BUCKET, 2);
  if (quota) return quota;

  if (request.headers.get("accept")?.includes("text/event-stream")) {
    return streamFeedback(id, result.tenantId, result.db, existing?.acks ?? [], meeting, result.actor);
  }

  try {
    const generated = await meetingFeedbackWorkflow({
      meetingId: id,
      tenantId: result.tenantId,
      actor: result.actor,
    });
    if (!generated) {
      return NextResponse.json({ error: NO_RESULT_ERROR }, { status: 502 });
    }

    const data = await loadFeedback(result.db, id);
    if (!data) {
      console.error(`[/api/meetings/[id]/feedback] meeting ${id}: feedback generated but could not be loaded`);
      return NextResponse.json({ error: NOT_LOADED_ERROR }, { status: 500 });
    }

    return NextResponse.json({ data });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[/api/meetings/[id]/feedback] generation error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

const ACK_SEVERITIES = ["critical", "warning", "suggestion"] as const;
const ACK_ACTIONS = ["ignore", "fixed", "restore"] as const;
type AckAction = (typeof ACK_ACTIONS)[number];

// PATCH /api/meetings/[id]/feedback — ignore / mark fixed / restore a finding
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize();
  if ("error" in result) return result.error;

  const gate = await gateFeedback(id);
  if (gate) return gate;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const key = body.key;
  const action = body.action;
  if (typeof key !== "string" || key.length === 0 || key.length > 200) {
    return NextResponse.json({ error: "Invalid finding key" }, { status: 400 });
  }
  if (typeof action !== "string" || !ACK_ACTIONS.includes(action as AckAction)) {
    return NextResponse.json({ error: "action must be ignore, fixed, or restore" }, { status: 400 });
  }
  const title = typeof body.title === "string" ? body.title.slice(0, 300) : "";
  const severity: FeedbackSeverity = ACK_SEVERITIES.includes(body.severity as FeedbackSeverity)
    ? (body.severity as FeedbackSeverity)
    : "suggestion";

  const row = await result.db.query.meetingFeedback.findFirst({
    where: eq(meetingFeedback.meetingId, id),
  });
  if (!row) {
    return NextResponse.json({ error: "No feedback exists for this meeting" }, { status: 404 });
  }

  const current: FeedbackAck[] = Array.isArray(row.acks) ? (row.acks as FeedbackAck[]) : [];
  const without = current.filter((a) => a.key !== key);
  const acks =
    action === "restore"
      ? without
      : [
          ...without,
          {
            key,
            title,
            severity,
            acknowledgedAt: new Date().toISOString(),
            resolution: action === "fixed" ? ("fixed" as const) : ("ignored" as const),
          },
        ];

  await result.db
    .update(meetingFeedback)
    .set({ acks, updatedAt: new Date() })
    .where(eq(meetingFeedback.id, row.id));

  return NextResponse.json({ acks });
}
