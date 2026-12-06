/**
 * Shared AI types and cost tracking.
 *
 * These previously lived in ai/vertex.ts, which made every consumer — including
 * Google Cloud Text-to-Speech and the minutes builder, neither of which does
 * inference on Vertex — depend on an LLM provider adapter. They are declared
 * here so provider adapters can come and go without touching them.
 */

// ── Meeting summary ──────────────────────────────────────────

export interface SummarySection {
  /**
   * The section's own uuid. Optional only because older callers predate it;
   * pass it wherever it is available. It reaches the model in
   * `<agenda_context>` and comes back on each item as `sectionId`, which is
   * what lets section-level output be matched exactly instead of by
   * comparing a title string the model rewrites at will.
   */
  id?: string;
  title: string;
  isPrivate: boolean;
  items: {
    id?: string;
    title: string;
    description: string;
    recommendedAction: string;
    // "MOTION" | "STATEMENT" | "ROLL_CALL" — defaults to MOTION when absent.
    // STATEMENT items don't expect a motion/vote; ROLL_CALL items track
    // presence rather than aye/nay.
    recommendedActionType?: string;
    attachments: {
      fileName: string;
      content?: string;
    }[];
  }[];
}

// ── Podcast script ───────────────────────────────────────────

export interface PodcastLine {
  speaker: "Alex" | "Jordan";
  text: string;
}

// ── Writing review ───────────────────────────────────────────

export interface WritingSuggestion {
  field: "title" | "description" | "recommendedAction";
  original: string;
  suggestion: string;
  reason: string;
}

// ── Text-to-speech cost tracking ─────────────────────────────
// Google Cloud TTS pricing: $16 per 1M characters (Journey voices). A Gateway
// speech model passes its own per-1M rate (xai/grok-tts is about $4.20).

export function addTtsCost(totalChars: number, pricePerMillionChars = 16): number {
  return (totalChars * pricePerMillionChars) / 1_000_000;
}
