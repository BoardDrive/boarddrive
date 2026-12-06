import { NextRequest, NextResponse } from "next/server";
import { asc, count } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { publicNoticeRecipients } from "@/lib/db/schema";
import {
  MAX_PRESS_NAME_LENGTH,
  MAX_PUBLIC_NOTICE_RECIPIENTS,
  normalizePressEmail,
} from "@/lib/email/public-notice";

// GET  /api/public-notice-recipients — the press list "Notify Public" sends to
// POST /api/public-notice-recipients — add one. Body: { email, name? }
//      (SUPERUSER both)
//
// The list is district-wide, not per meeting: newspapers want every agenda.
// Capped so one Notify Public send stays a bounded fan-out.

export async function GET() {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const db = await getTenantDb();
  const recipients = await db
    .select({
      id: publicNoticeRecipients.id,
      email: publicNoticeRecipients.email,
      name: publicNoticeRecipients.name,
    })
    .from(publicNoticeRecipients)
    .orderBy(asc(publicNoticeRecipients.name), asc(publicNoticeRecipients.email));

  return NextResponse.json({ recipients });
}

export async function POST(request: NextRequest) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const body = await request.json().catch(() => null);
  const email = normalizePressEmail(body?.email);
  if (!email) {
    return NextResponse.json({ error: "Enter a valid email address" }, { status: 400 });
  }
  const rawName: unknown = body?.name ?? null;
  if (rawName !== null && typeof rawName !== "string") {
    return NextResponse.json({ error: "Name must be text" }, { status: 400 });
  }
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (name.length > MAX_PRESS_NAME_LENGTH) {
    return NextResponse.json(
      { error: `Name must be ${MAX_PRESS_NAME_LENGTH} characters or fewer` },
      { status: 400 }
    );
  }

  const db = await getTenantDb();
  const [{ total }] = await db.select({ total: count() }).from(publicNoticeRecipients);
  if (total >= MAX_PUBLIC_NOTICE_RECIPIENTS) {
    return NextResponse.json(
      { error: `The list is limited to ${MAX_PUBLIC_NOTICE_RECIPIENTS} addresses` },
      { status: 400 }
    );
  }

  // The unique index decides a duplicate, so two simultaneous adds cannot both
  // get in.
  const [created] = await db
    .insert(publicNoticeRecipients)
    .values({ email, name: name || null })
    .onConflictDoNothing()
    .returning({
      id: publicNoticeRecipients.id,
      email: publicNoticeRecipients.email,
      name: publicNoticeRecipients.name,
    });
  if (!created) {
    return NextResponse.json({ error: "That address is already on the list" }, { status: 409 });
  }

  return NextResponse.json({ recipient: created }, { status: 201 });
}
