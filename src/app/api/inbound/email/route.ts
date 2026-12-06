/**
 * Inbound email → agenda item.
 *
 * Transport only. This handler answers four questions — is the delivery
 * genuine, is it a message we should act on, which district is it for, and is
 * the address's token right — and then hands off to `intakeAgendaItem`, which
 * owns every decision about what actually happens. Anything that would also be
 * true of an SMS bridge or a quick-add box belongs down there, not here.
 *
 * ── Why almost everything returns 200 ───────────────────────────────
 *
 * A non-2xx makes the Email Worker reject the message, and its sender gets a
 * bounce. That is right for "we were down": the sender learns it did not go in.
 * It is wrong for everything else — a message from a stranger, for a district
 * that does not exist, or with a bad token will fail identically every time,
 * and bouncing it only hands an anonymous sender an answer. Worse, a
 * distinguishable error is an oracle — a 404 for an unknown slug and
 * a 403 for a bad token together tell an anonymous caller which districts are
 * real. So an unusable delivery is accepted and dropped, and the response body
 * says only what our own logs need.
 *
 * The exceptions are deliberate: a bad signature is 401 (nothing legitimate
 * produces one, and the Worker logs it and bounces, which is how a mismatched
 * secret gets noticed), and an unparseable body is 400.
 */
import { NextRequest, NextResponse } from "next/server";
import { getPlatformSetting, getTenantSetting } from "@/lib/settings";
import { getTenantBySlug } from "@/lib/tenant";
import { displayName, findIntakeRecipient, normalizeAddress } from "@/lib/agenda-intake/address";
import {
  failsSenderAuthentication,
  isAutomatedMessage,
  normalizeInboundEmail,
} from "@/lib/agenda-intake/payload";
import { tokensMatch, verifyWebhookSignature } from "@/lib/agenda-intake/signature";
import { getIntakeToken } from "@/lib/agenda-intake/token";
import { intakeAgendaItem } from "@/lib/agenda-intake/intake";
import { sendIntakeReply } from "@/lib/agenda-intake/reply";

// AsyncLocalStorage (AI usage attribution, PII tracking) and node:crypto.

// The note is read by a model and any files are stored one after another (Drive
// takes a second or two each), so this can outrun a short default.
export const maxDuration = 60;

/** Accepted and dropped. `reason` is for our logs, not for the caller. */
function ignored(reason: string): NextResponse {
  return NextResponse.json({ status: "ignored", reason });
}

export async function POST(request: NextRequest) {
  // Read the RAW body: the signature covers the exact bytes sent, so parsing
  // first and re-serializing would verify something the Worker never signed.
  const rawBody = await request.text();

  const secret = await getPlatformSetting("agendaEmailWebhookSecret");
  const signature = verifyWebhookSignature(secret, request.headers, rawBody);
  if (!signature.ok) {
    console.error(`[/api/inbound/email] rejected delivery: ${signature.reason}`);
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Malformed JSON" }, { status: 400 });
  }

  const email = normalizeInboundEmail(payload);
  if (!email) return ignored("not_a_received_email");

  if (isAutomatedMessage(email.headers, email.from, email.subject)) {
    return ignored("automated_message");
  }
  if (failsSenderAuthentication(email.headers)) {
    console.warn(`[/api/inbound/email] sender authentication failed for a sender at ${email.from.split("@").pop()?.replace(/[>\s].*$/, "") || "unknown domain"}`);
    return ignored("sender_authentication_failed");
  }

  const recipient = findIntakeRecipient(email.to);
  if (!recipient) return ignored("no_intake_recipient");

  const tenant = await getTenantBySlug(recipient.parsed.slug);
  if (!tenant || tenant.status === "SUSPENDED") return ignored("unknown_tenant");

  if (!tokensMatch(await getIntakeToken(tenant.id), recipient.parsed.token)) {
    console.warn(`[/api/inbound/email] bad address token for tenant ${tenant.slug}`);
    return ignored("bad_token");
  }

  const senderEmail = normalizeAddress(email.from);
  const outcome = await intakeAgendaItem({
    tenantId: tenant.id,
    plan: tenant.plan,
    senderEmail,
    senderName: displayName(email.from),
    subject: email.subject,
    body: email.body,
    messageId: email.messageId,
    attachments: email.attachments,
  });

  if (outcome.status === "created") {
    console.log(
      `[/api/inbound/email] ${tenant.slug}: created item ${outcome.itemId} on meeting ${outcome.meetingId}`
    );
  } else if (outcome.status !== "duplicate") {
    console.log(`[/api/inbound/email] ${tenant.slug}: ${outcome.status} — ${outcome.message}`);
  }

  // The item is already saved; a reply that will not send is logged inside
  // sendIntakeReply and must not turn a success into a retry.
  await sendIntakeReply({
    to: senderEmail,
    districtName: (await getTenantSetting("districtName", tenant.id)) ?? tenant.name,
    tenantSlug: tenant.slug,
    outcome,
  });

  return NextResponse.json({ status: outcome.status });
}
