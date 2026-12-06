/**
 * Which of a meeting's attachments the privacy check (beta
 * `attachmentPrivacyCheckEnabled`) holds back from publishing.
 *
 * One rule, read by both the publish checklist (to show the list) and the
 * publish route (to refuse without an acknowledgement), so the two cannot
 * disagree about what needs a look.
 *
 * Flagged: a PUBLIC attachment — not private itself, not in a private item or
 * section — whose check came back high, review or unknown, or has not finished
 * ("pending"), and that nobody has acknowledged yet. Never-checked files
 * (null: uploaded before the beta, or with it off) are counted, not flagged:
 * flagging every older file would bury the real ones.
 */

import { asc, eq, inArray } from "drizzle-orm";
import type { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, attachments, sections } from "@/lib/db/schema";
import type { SensitivityLevel } from "@/lib/attachments/sensitivity";

type TenantDb = Awaited<ReturnType<typeof getTenantDb>>;

/** Levels that stop at publish. "low" and null do not. */
const FLAGGED_LEVELS: ReadonlySet<string> = new Set<SensitivityLevel | "pending">([
  "high",
  "review",
  "unknown",
  "pending",
]);

const PENDING_REASON = "Still being checked, or the check did not finish. Look at it before publishing.";

export interface PrivacyFlag {
  attachmentId: string;
  fileName: string;
  /** For the first-page preview: only PDFs get one. */
  mimeType: string;
  /** Where it lives, so the checklist can switch it private in place. */
  sectionId: string;
  itemId: string;
  itemTitle: string;
  sectionTitle: string;
  level: Exclude<SensitivityLevel, "low"> | "pending";
  reasons: string[];
}

interface MeetingPrivacyFlags {
  flags: PrivacyFlag[];
  /** Public files with no check on record. Shown as a count, never flagged. */
  unchecked: number;
}

/** The slice of the meeting graph the rule reads. */
export interface PrivacyGraphSection {
  id: string;
  title: string;
  isPrivate: boolean;
  items: {
    id: string;
    title: string;
    isPrivate: boolean;
    attachments: {
      id: string;
      fileName: string;
      mimeType: string;
      isPrivate: boolean;
      /** Link and HTML attachments have no file, so nothing to check. */
      hasFile: boolean;
      privacyLevel: string | null;
      privacyReasons: string[] | null;
      privacyAcknowledgedAt: Date | null;
    }[];
  }[];
}

export function privacyFlagsFor(graph: PrivacyGraphSection[]): MeetingPrivacyFlags {
  const flags: PrivacyFlag[] = [];
  let unchecked = 0;
  for (const section of graph) {
    if (section.isPrivate) continue;
    for (const item of section.items) {
      if (item.isPrivate) continue;
      for (const a of item.attachments) {
        if (a.isPrivate || !a.hasFile) continue;
        if (a.privacyLevel === null) {
          unchecked++;
          continue;
        }
        if (!FLAGGED_LEVELS.has(a.privacyLevel) || a.privacyAcknowledgedAt) continue;
        const level = a.privacyLevel as PrivacyFlag["level"];
        flags.push({
          attachmentId: a.id,
          fileName: a.fileName,
          mimeType: a.mimeType,
          sectionId: section.id,
          itemId: item.id,
          itemTitle: item.title,
          sectionTitle: section.title,
          level,
          reasons: level === "pending" ? [PENDING_REASON] : (a.privacyReasons ?? []),
        });
      }
    }
  }
  return { flags, unchecked };
}

/** Read the meeting's graph — only the columns the rule needs — and apply it. */
export async function loadPrivacyFlags(db: TenantDb, meetingId: string): Promise<MeetingPrivacyFlags> {
  const rows = await db.query.sections.findMany({
    where: eq(sections.meetingId, meetingId),
    orderBy: [asc(sections.sortOrder)],
    columns: { id: true, title: true, isPrivate: true },
    with: {
      items: {
        orderBy: [asc(agendaItems.sortOrder)],
        columns: { id: true, title: true, isPrivate: true },
        with: {
          attachments: {
            orderBy: [asc(attachments.sortOrder)],
            columns: {
              id: true,
              fileName: true,
              mimeType: true,
              isPrivate: true,
              driveFileId: true,
              storageKey: true,
              privacyLevel: true,
              privacyReasons: true,
              privacyAcknowledgedAt: true,
            },
          },
        },
      },
    },
  });
  return privacyFlagsFor(
    rows.map((s) => ({
      ...s,
      items: s.items.map((i) => ({
        ...i,
        attachments: i.attachments.map(({ driveFileId, storageKey, ...a }) => ({
          ...a,
          hasFile: !!(driveFileId || storageKey),
        })),
      })),
    }))
  );
}

/**
 * Record that `actorLabel` looked at these flagged files and published anyway.
 * Ids are the caller's flagged set, so this cannot stamp an attachment of
 * another meeting.
 */
export async function acknowledgePrivacyFlags(
  db: TenantDb,
  attachmentIds: string[],
  actorLabel: string
): Promise<void> {
  if (attachmentIds.length === 0) return;
  await db
    .update(attachments)
    .set({ privacyAcknowledgedAt: new Date(), privacyAcknowledgedBy: actorLabel })
    .where(inArray(attachments.id, attachmentIds));
}
