/**
 * The gates "Ask this document" runs before anything else — shared by the
 * status check (./status/route.ts) and the question (./route.ts) so the button and the
 * answer can never disagree about who may ask. Order and reasons: see the
 * header of ./route.ts.
 */
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getAuthUser, type AuthenticatedUser } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { canAskDocuments } from "@/lib/permissions";
import { featureEnabledForUser } from "@/lib/feature-allowlist";
import { getTenantSetting } from "@/lib/settings";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, attachments, meetings, sections } from "@/lib/db/schema";
import { hideAiForViewer } from "@/lib/db/queries";
import { attachmentAccessDenied, isPrivateAttachment } from "@/lib/attachments/attachment-access";
import { getAttachmentConsentMode } from "@/lib/ai-settings";
import { getTenantId } from "@/lib/tenant";

/** Why the Ask tab cannot answer about this file, when it is drawn at all. */
export type Unavailable = "unsupported" | "no-consent" | "no-text";

type Gate =
  | { kind: "not-found" }
  | { kind: "hidden"; response?: NextResponse }
  | { kind: "unavailable"; reason: Unavailable }
  | {
      kind: "ok";
      user: AuthenticatedUser;
      tenantId: string;
      file: {
        id: string;
        fileName: string;
        agendaItemId: string;
        meetingId: string;
        boardOnly: boolean;
      };
    };

export async function askGate(attachmentId: string): Promise<Gate> {
  const user = await getAuthUser();
  if (!user) return { kind: "not-found" };
  if (!canAskDocuments(user.role)) return { kind: "hidden" };

  const featureGate = await requireFeature("aiDocumentChatEnabled");
  if (featureGate) return { kind: "hidden", response: featureGate };

  const tenantId = await getTenantId();
  if (!tenantId) return { kind: "not-found" };
  const allowlist = await getTenantSetting("aiDocumentChatEmails", tenantId);
  if (!featureEnabledForUser(true, allowlist, user.email)) return { kind: "hidden" };

  const db = await getTenantDb();
  const rows = await db
    .select({
      id: attachments.id,
      fileName: attachments.fileName,
      mimeType: attachments.mimeType,
      aiConsent: attachments.aiConsent,
      isPrivate: attachments.isPrivate,
      driveFileId: attachments.driveFileId,
      storageKey: attachments.storageKey,
      agendaItemId: agendaItems.id,
      itemIsPrivate: agendaItems.isPrivate,
      itemCreatedBy: agendaItems.createdBy,
      sectionIsPrivate: sections.isPrivate,
      meetingId: meetings.id,
      meetingStatus: meetings.status,
      meetingDate: meetings.date,
      meetingTime: meetings.time,
    })
    .from(attachments)
    .innerJoin(agendaItems, eq(attachments.agendaItemId, agendaItems.id))
    .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
    .innerJoin(meetings, eq(sections.meetingId, meetings.id))
    .where(eq(attachments.id, attachmentId))
    .limit(1);
  const row = rows[0];
  if (!row) return { kind: "not-found" };

  const facts = {
    isPrivate: row.isPrivate,
    itemIsPrivate: row.itemIsPrivate,
    itemCreatedBy: row.itemCreatedBy,
    sectionIsPrivate: row.sectionIsPrivate,
    meeting: { id: row.meetingId, status: row.meetingStatus, date: row.meetingDate, time: row.meetingTime },
  };
  if (await attachmentAccessDenied(facts, user)) return { kind: "not-found" };
  // The viewer shows these roles no AI content for this meeting; an Ask tab
  // would be a way round that.
  if (hideAiForViewer(user, row.meetingStatus)) return { kind: "hidden" };

  // Page text comes from a stored PDF's text layer. A link, a paste, a Google
  // Doc or an Office file has none to read here.
  if (row.mimeType !== "application/pdf" || (!row.driveFileId && !row.storageKey)) {
    return { kind: "unavailable", reason: "unsupported" };
  }
  if (!row.aiConsent || (await getAttachmentConsentMode(tenantId)) === "never") {
    return { kind: "unavailable", reason: "no-consent" };
  }

  return {
    kind: "ok",
    user,
    tenantId,
    file: {
      id: row.id,
      fileName: row.fileName,
      agendaItemId: row.agendaItemId,
      meetingId: row.meetingId,
      boardOnly: isPrivateAttachment(facts),
    },
  };
}

export const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

