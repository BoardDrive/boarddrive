import type { Role } from "@/lib/types";
import type { ToolsVisibilityConfig } from "@/lib/tools-config";

/**
 * One answer to one question a user would actually ask.
 *
 * A topic is deliberately NOT a description of a UI element. "Publish" is one
 * action, one Tools-menu entry, and several clicks — but one topic. "Private
 * sections" is zero actions and three topics, because "what is it", "how do I
 * set one", and "who can see it" have different answers and get asked
 * separately.
 *
 * Bodies stay short (~150 words) and describe *behaviour*, not choreography.
 * Click-by-click paths are what break when a button moves; the `tour` field
 * exists so the guided tour can do the pointing instead. Each body should
 * cover four things: what it does, who is allowed, where it lives, and the one
 * thing that surprises people.
 *
 * Markup subset (see HelpTopicBody): blank-line paragraphs, **bold**, and
 * `:icon:name:` for an allowlisted Lucide icon that matches a real control
 * (e.g. `:icon:grip:`, `:icon:tools:`, `:icon:printer:`). Icons get the same
 * amber pulse border as the spotlight comet.
 */
export interface HelpTopic {
  /** Stable identifier. The model cites these, so renaming one breaks
   *  previously-logged citations — add a new topic instead. */
  id: string;
  title: string;
  /** Drives the non-AI FAQ search on /help. Include the words users type,
   *  not the words the codebase uses ("go live", not "status transition"). */
  keywords: string[];
  /**
   * Whole questions a user might type to reach this topic — the same intent in
   * several different vocabularies, not restatements of the title.
   *
   * Keywords are labels; these are sentences, and they exist because ranking
   * decides what the AI assistant is allowed to see. A question phrased in
   * words the corpus never uses ("how do I take the agenda back down?") ranks
   * nothing, and the assistant answers "that isn't covered" for a topic that
   * covers it exactly.
   *
   * Write 4-6, and spend them on the phrasings the title and keywords do NOT
   * already cover: the user's word for the thing ("binder" for packet, "invite"
   * for add user), the symptom rather than the feature ("the button is greyed
   * out"), and the panicked version ("I published it by mistake"). Each one
   * should be unique across the corpus — two topics claiming the same question
   * means one of them is wrong.
   */
  phrasings?: string[];
  /** Who may be shown this topic at all. Filtering happens before the corpus
   *  reaches the model, so a STAFF user is never told about a control they
   *  cannot see. */
  roles: Role[];
  requiresPro?: boolean;
  /** Tenant toggle from src/lib/tools-config.ts that must be on. */
  requiresTool?: keyof ToolsVisibilityConfig;
  /** Deep link. ":meetingId" is interpolated from the caller's current route
   *  when one is available; topics using it should still read sensibly
   *  without a meeting in context. */
  href?: string;
  /** Existing guided-tour anchor, so an answer can offer "Show me →".
   *  `target` must match a data-tour value that exists in the DOM once
   *  `openTrigger` (if set) has been clicked open — some targets (e.g. one
   *  status option in the Tools menu) only render inside an open dropdown.
   *  Set `openTrigger` equal to `target` to ring and click a single control
   *  with no second hop (e.g. expand a collapsed panel). */
  tour?: { tourId: string; target: string; openTrigger?: string };
  /** The step-by-step guide on the help site (help/articles/<slug>.html)
   *  that walks through this topic. Its video is what "Watch video" plays —
   *  the same file the help site serves (src/lib/help/guides.ts). */
  guide?: string;
  body: string;
  /** Set at read time — never on an authored topic literal. True when the
   *  topic's guide has a video, or a platform admin attached one. */
  hasVideo?: boolean;
}

/** What the caller is allowed to see, used to filter the corpus. */
export interface HelpAudience {
  role: Role;
  isProEnabled: boolean;
  tools: ToolsVisibilityConfig;
}

export function isTopicVisible(topic: HelpTopic, audience: HelpAudience): boolean {
  if (!topic.roles.includes(audience.role)) return false;
  if (topic.requiresPro && !audience.isProEnabled) return false;
  if (topic.requiresTool && !audience.tools[topic.requiresTool]) return false;
  return true;
}
