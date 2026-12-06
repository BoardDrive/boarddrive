import type { HelpTopic } from "@/lib/help/types";
import { MEETING_TOPICS } from "@/lib/help/topics/meetings";
import { ATTACHMENT_TOPICS } from "@/lib/help/topics/attachments";
import { DOWNLOAD_TOPICS } from "@/lib/help/topics/downloads";
import { AI_TOOL_TOPICS } from "@/lib/help/topics/ai-tools";
import { MINUTES_TOPICS } from "@/lib/help/topics/minutes";
import { SETTINGS_TOPICS } from "@/lib/help/topics/settings";
import { USER_ACCESS_TOPICS } from "@/lib/help/topics/users-access";

/**
 * The whole help corpus, in the order topics should be offered when nothing
 * else ranks them. Explicit imports rather than a barrel — CLAUDE.md reserves
 * barrels for @/ee and @/ee/client.
 *
 * This module is client-safe: static topic data and pure helpers only.
 * Override merging / DB reads live in registry-server.ts.
 */
/**
 * Browse order, and the headings the browse list is grouped under. Searching
 * ignores these entirely — a ranked result set is grouped by "Show me" vs
 * "Describe for me" instead, because relevance beats subject when someone has
 * typed a question.
 *
 * The labels are what a district administrator would call the area, not what
 * the source files are named: "Agenda & meetings" rather than "meetings.ts".
 */
export const HELP_TOPIC_GROUPS: { label: string; topics: HelpTopic[] }[] = [
  { label: "Agenda & meetings", topics: MEETING_TOPICS },
  { label: "Items & attachments", topics: ATTACHMENT_TOPICS },
  { label: "Printing & packets", topics: DOWNLOAD_TOPICS },
  { label: "AI tools", topics: AI_TOOL_TOPICS },
  { label: "Minutes", topics: MINUTES_TOPICS },
  { label: "Users & access", topics: USER_ACCESS_TOPICS },
  { label: "District settings", topics: SETTINGS_TOPICS },
];

export const HELP_TOPICS: HelpTopic[] = HELP_TOPIC_GROUPS.flatMap((g) => g.topics);

// Category label for each topic group, keyed by the arrays above — used only
// by the platform admin's topic picker to group the flat corpus. Doesn't
// affect search, ranking, or anything a district-facing user sees.
const CATEGORY_BY_TOPIC_ID = new Map<string, string>([
  ...MEETING_TOPICS.map((t) => [t.id, "Meetings"] as const),
  ...ATTACHMENT_TOPICS.map((t) => [t.id, "Attachments"] as const),
  ...DOWNLOAD_TOPICS.map((t) => [t.id, "Downloads"] as const),
  ...AI_TOOL_TOPICS.map((t) => [t.id, "AI Tools"] as const),
  ...MINUTES_TOPICS.map((t) => [t.id, "Minutes"] as const),
  ...USER_ACCESS_TOPICS.map((t) => [t.id, "Users & Access"] as const),
  ...SETTINGS_TOPICS.map((t) => [t.id, "Settings"] as const),
]);

export function topicCategoryLabel(id: string): string {
  return CATEGORY_BY_TOPIC_ID.get(id) ?? "Other";
}

/**
 * Buckets an already-filtered list under the browse headings, dropping groups
 * that filtering emptied. Takes the visible topics rather than an audience so
 * both help surfaces can group the same list they already hold — and so a
 * caller can never show a heading over topics the audience filter removed.
 */
export function groupTopicsForBrowse(
  topics: HelpTopic[]
): { label: string; topics: HelpTopic[] }[] {
  const visible = new Set(topics.map((t) => t.id));
  return HELP_TOPIC_GROUPS.map((group) => ({
    label: group.label,
    topics: group.topics.filter((t) => visible.has(t.id)),
  })).filter((group) => group.topics.length > 0);
}
