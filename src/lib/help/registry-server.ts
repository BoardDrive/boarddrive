import "server-only";

import type { HelpAudience, HelpTopic } from "@/lib/help/types";
import { guideVideo } from "@/lib/help/guides";
import { isTopicVisible } from "@/lib/help/types";
import { rankHelpTopics } from "@/lib/help/search";
import { loadHelpOverrides, applyOverride } from "@/lib/help/overrides";
import { HELP_TOPICS } from "@/lib/help/registry";

/**
 * The corpus with platform-admin overrides (title/body/video) merged in.
 * Every other export in this file goes through this — override once, at the
 * single choke point, rather than re-merging in each caller.
 *
 * Lives here (not registry.ts) so client imports of the static corpus never
 * pull getControlDb / pg into the browser bundle.
 */
export async function getEffectiveTopics(): Promise<HelpTopic[]> {
  const overrides = await loadHelpOverrides();
  return HELP_TOPICS.map((t) => {
    const topic = applyOverride(t, overrides.get(t.id));
    // A guide's video counts too — it is what "Watch video" plays first.
    return guideVideo(topic.guide) ? { ...topic, hasVideo: true } : topic;
  });
}

/**
 * Single source of truth for what a given user may be told, shared by the
 * /help FAQ page and the AI ask route so the two can never disagree.
 */
export async function filterTopicsForUser(audience: HelpAudience): Promise<HelpTopic[]> {
  const topics = await getEffectiveTopics();
  return topics.filter((t) => isTopicVisible(t, audience));
}

export async function getTopicById(id: string): Promise<HelpTopic | undefined> {
  const topics = await getEffectiveTopics();
  return topics.find((t) => t.id === id);
}

/**
 * Keyword search over the filtered corpus. Ranking lives in rankHelpTopics —
 * title / keyword / body with whole-word preference — so the FAQ UI and the
 * ask route stay aligned.
 */
export async function searchTopics(query: string, audience: HelpAudience): Promise<HelpTopic[]> {
  return rankHelpTopics(await filterTopicsForUser(audience), query);
}
