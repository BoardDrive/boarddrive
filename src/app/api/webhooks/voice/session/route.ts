import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { phoneCalls, users } from "@/lib/db/schema";
import { getPlatformSetting, getTenantSetting } from "@/lib/settings";
import { recordAiSend } from "@/lib/ai-privacy";
import {
  CALL_HANG_UP_AFTER_SECONDS,
  CALL_WRAP_UP_AFTER_SECONDS,
  END_CALL_TOOL,
  FEATURE_REQUEST_GREETING_NOTE,
  FEATURE_REQUEST_HANG_UP_AFTER_SECONDS,
  FEATURE_REQUEST_TOOLS,
  FEATURE_REQUEST_WRAP_UP_AFTER_SECONDS,
  TERMINAL_CALL_STATUSES,
  WRAP_UP_INSTRUCTIONS,
  bridgeAuthorized,
  buildBriefingInstructions,
  buildBriefingSessionConfig,
  buildFeatureRequestInstructions,
  getVoiceModel,
  loadCallBriefingAgenda,
  mintRealtimeCredential,
  resolveCallToken,
} from "@/ee";

/**
 * POST /api/webhooks/voice/session  { token } — the voice bridge, once Twilio
 * has connected a live person, asks for everything it needs to open the
 * realtime session: a short-lived Gateway credential and the session config.
 *
 * Single use per call. The row is claimed with a conditional UPDATE on
 * `connected_at IS NULL`, so a replayed token cannot open a second paid
 * session for the same call.
 */

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  if (!(await bridgeAuthorized(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: { token?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const resolved = await resolveCallToken(body.token);
  if (!resolved || TERMINAL_CALL_STATUSES.has(resolved.call.status)) {
    return NextResponse.json({ error: "Call not found" }, { status: 404 });
  }
  const { tenantId, call } = resolved;
  const db = await getTenantDb(tenantId);

  const claimed = await db
    .update(phoneCalls)
    .set({ connectedAt: new Date(), status: "in-progress" })
    .where(and(eq(phoneCalls.id, call.id), isNull(phoneCalls.connectedAt)))
    .returning({ id: phoneCalls.id });
  if (claimed.length === 0) {
    return NextResponse.json({ error: "Call already connected" }, { status: 409 });
  }

  if (resolved.kind === "feature_request") {
    // No district content reaches the model on this call — the caller's first
    // name and the district's name only — so there is no disclosure row.
    const [caller, districtName, voice, credential] = await Promise.all([
      db.query.users.findFirst({ where: eq(users.id, call.userId), columns: { name: true } }),
      getTenantSetting("districtName", tenantId),
      getPlatformSetting("aiVoiceName"),
      mintCredential(),
    ]);
    if (credential instanceof Error) {
      await db.update(phoneCalls).set({ errorMessage: credential.message }).where(eq(phoneCalls.id, call.id));
      return NextResponse.json({ error: "Voice model unavailable" }, { status: 502 });
    }
    console.log(`[/api/webhooks/voice/session] feature request ready in ${Date.now() - startedAt}ms (${credential.model})`);
    return NextResponse.json({
      gateway: { url: credential.url, token: credential.token, model: credential.model },
      session: buildBriefingSessionConfig({
        instructions: buildFeatureRequestInstructions({
          districtName: districtName ?? "",
          callerFirstName: firstNameOf(caller?.name),
        }),
        voice: voice || null,
        tools: FEATURE_REQUEST_TOOLS,
      }),
      greetingNote: FEATURE_REQUEST_GREETING_NOTE,
      wrapUpInstructions: WRAP_UP_INSTRUCTIONS,
      wrapUpAfterSeconds: FEATURE_REQUEST_WRAP_UP_AFTER_SECONDS,
      hangUpAfterSeconds: FEATURE_REQUEST_HANG_UP_AFTER_SECONDS,
      endCallTool: END_CALL_TOOL,
    });
  }

  const meetingId = resolved.call.meetingId;

  // Everything below is independent, so it runs at once: this route sits on
  // the path between the person saying "hello" and the agent answering. The
  // disclosure row is written alongside rather than after: the agenda outline
  // only reaches the model once the bridge sends this response on, so the
  // row still precedes the disclosure. A failed mint is recorded on the row.
  const [agenda, caller, districtName, voice, credential] = await Promise.all([
    // Primes the per-call cache the tools route reads on this instance.
    loadCallBriefingAgenda(call.id, tenantId, meetingId, call.userId),
    db.query.users.findFirst({ where: eq(users.id, call.userId), columns: { name: true } }),
    getTenantSetting("districtName", tenantId),
    getPlatformSetting("aiVoiceName"),
    mintCredential(),
    recordAiSend({
      meetingId,
      actorUserId: call.userId,
      tenantId,
      detail: "Phone briefing call: open-session agenda content, board summaries, Private notes, and attachment descriptions and summaries (private attachments included)",
    }),
  ]);
  if (!agenda) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }
  if (credential instanceof Error) {
    await db
      .update(phoneCalls)
      .set({ errorMessage: credential.message })
      .where(eq(phoneCalls.id, call.id));
    return NextResponse.json({ error: "Voice model unavailable" }, { status: 502 });
  }

  // One line per call, timing only — no agenda content, no caller details.
  console.log(`[/api/webhooks/voice/session] ready in ${Date.now() - startedAt}ms (${credential.model})`);

  const firstName = firstNameOf(caller?.name);
  return NextResponse.json({
    gateway: { url: credential.url, token: credential.token, model: credential.model },
    session: buildBriefingSessionConfig({
      instructions: buildBriefingInstructions({ agenda, districtName: districtName ?? "", callerFirstName: firstName,
        today: new Date().toISOString().slice(0, 10),
      }),
      voice: voice || null,
    }),
    wrapUpInstructions: WRAP_UP_INSTRUCTIONS,
    wrapUpAfterSeconds: CALL_WRAP_UP_AFTER_SECONDS,
    hangUpAfterSeconds: CALL_HANG_UP_AFTER_SECONDS,
    endCallTool: END_CALL_TOOL,
  });
}

function firstNameOf(name: string | null | undefined): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

/** A short-lived Gateway credential, or the error to record on the row. */
function mintCredential() {
  return getVoiceModel()
    .then((model) => mintRealtimeCredential(model))
    .catch((err: unknown) => {
      console.error("[/api/webhooks/voice/session] failed to mint realtime credential:", err);
      return err instanceof Error ? err : new Error(String(err));
    });
}
