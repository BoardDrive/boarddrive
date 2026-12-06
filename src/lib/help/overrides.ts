import "server-only";

/**
 * Platform-admin overrides for the hardcoded help corpus. A row in
 * `help_article_overrides` only exists for a topic someone has actually
 * edited; everything else falls back to the code-defined `HelpTopic`.
 *
 * Cached in-memory with the same short-TTL pattern as src/lib/settings.ts —
 * clearHelpOverridesCache() is called by the write routes to force a refresh.
 */
import { getControlDb } from "@/lib/db/control";
import { helpArticleOverrides } from "@/lib/db/control-schema";
import { SETTINGS_CACHE_TTL_MS } from "@/lib/constants";
import type { HelpTopic } from "@/lib/help/types";

export type HelpOverrideRow = typeof helpArticleOverrides.$inferSelect;

let cache: Map<string, HelpOverrideRow> | null = null;
let expiresAt = 0;

export function clearHelpOverridesCache(): void {
  cache = null;
  expiresAt = 0;
}

export async function loadHelpOverrides(): Promise<Map<string, HelpOverrideRow>> {
  const now = Date.now();
  if (cache && expiresAt > now) return cache;

  const db = getControlDb();
  const rows = await db.select().from(helpArticleOverrides);
  cache = new Map(rows.map((row) => [row.topicId, row]));
  expiresAt = now + SETTINGS_CACHE_TTL_MS;
  return cache;
}

export async function loadHelpOverride(topicId: string): Promise<HelpOverrideRow | undefined> {
  const overrides = await loadHelpOverrides();
  return overrides.get(topicId);
}

/** Merge one topic's override row (if any) into its code-defined default. */
export function applyOverride(topic: HelpTopic, row?: HelpOverrideRow): HelpTopic {
  if (!row) return topic;
  return {
    ...topic,
    title: row.titleOverride ?? topic.title,
    body: row.bodyOverride ?? topic.body,
    hasVideo: !!row.videoStorageKey,
  };
}
