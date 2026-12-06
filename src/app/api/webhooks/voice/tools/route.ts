import { NextRequest, NextResponse } from "next/server";
import {
  FIND_IN_DOCUMENT_TOOL,
  TERMINAL_CALL_STATUSES,
  bridgeAuthorized,
  findInDocument,
  loadCallBriefingAgenda,
  resolveCallToken,
  runBriefingTool,
  runFeatureRequestTool,
} from "@/ee";

/**
 * POST /api/webhooks/voice/tools  { token, name, arguments } — the voice bridge
 * relays a function call from the realtime model. The model only ever learns
 * what these tools return, and they read the agenda through the same
 * closed-session filter the session outline was built with.
 *
 * The agenda is reloaded per call rather than cached in the bridge: an item
 * made private mid-call stops being answerable on the next question.
 *
 * A feature-request call (src/ee/voice/feature-request.ts) has no agenda;
 * its save tool emails the request instead.
 *
 * find_in_document is the one slow tool (a download, a PDF parse and a model
 * call): it reads pages of an attachment on demand. See
 * src/ee/voice/document-search.ts.
 */
// find_in_document downloads and parses a whole PDF on a cold cache.
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  if (!(await bridgeAuthorized(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: { token?: unknown; name?: unknown; arguments?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (typeof body.name !== "string" || body.name.length > 64) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  // Room for a feature request's fields; a cut-off argument string fails to
  // parse and the model is told so.
  const args = typeof body.arguments === "string" ? body.arguments.slice(0, 12_000) : "";

  const resolved = await resolveCallToken(body.token);
  // Only a connected, still-live call may run tools.
  if (
    !resolved ||
    !resolved.call.connectedAt ||
    TERMINAL_CALL_STATUSES.has(resolved.call.status)
  ) {
    return NextResponse.json({ error: "Call not found" }, { status: 404 });
  }

  if (resolved.kind === "feature_request") {
    const output = await runFeatureRequestTool(
      { tenantId: resolved.tenantId, callId: resolved.call.id, userId: resolved.call.userId },
      body.name,
      args
    );
    return NextResponse.json({ output });
  }

  const agenda = await loadCallBriefingAgenda(
    resolved.call.id,
    resolved.tenantId,
    resolved.call.meetingId,
    resolved.call.userId,
  );
  if (!agenda) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });

  if (body.name === FIND_IN_DOCUMENT_TOOL) {
    const output = await findInDocument({
      tenantId: resolved.tenantId,
      meetingId: resolved.call.meetingId,
      callerUserId: resolved.call.userId,
      agenda,
      rawArgs: args,
    });
    return NextResponse.json({ output });
  }
  return NextResponse.json({ output: runBriefingTool(agenda, body.name, args) });
}
