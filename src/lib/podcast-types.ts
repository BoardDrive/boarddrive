// Mirrors PodcastLine in src/ee/ai/types.ts. Kept client-safe so the podcast
// editor page never pulls in EE server modules.

export const PODCAST_SPEAKERS = ["Alex", "Jordan"] as const;
export type PodcastSpeaker = (typeof PODCAST_SPEAKERS)[number];

export interface PodcastLine {
  speaker: PodcastSpeaker;
  text: string;
}

/**
 * Envelope stored as JSON in meetings.podcast_script.
 *
 * Rows written before the AI Podcast Maker landed hold a bare PodcastLine[]
 * instead — parsePodcastScript() normalizes both shapes.
 */
export interface PodcastScript {
  version: 1;
  lines: PodcastLine[];
  /** ISO timestamp of the last AI generation. */
  generatedAt: string;
  /** ISO timestamp of the last human edit, or null if never edited. */
  editedAt: string | null;
}

export interface PodcastScriptResponse {
  meetingId: string;
  script: PodcastScript | null;
}

// Mirrors the `job_status` pg enum (src/lib/db/schema.ts). Duplicated here
// (rather than imported) to keep this module client-safe — see the file
// banner above.
export type PodcastJobStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";

export interface PodcastJob {
  id: string;
  status: PodcastJobStatus;
  errorMessage: string | null;
}

function isPodcastLine(value: unknown): value is PodcastLine {
  if (typeof value !== "object" || value === null) return false;
  const line = value as Record<string, unknown>;
  return (
    PODCAST_SPEAKERS.includes(line.speaker as PodcastSpeaker) &&
    typeof line.text === "string"
  );
}

/**
 * Read the podcast_script column into a PodcastScript, tolerating the legacy
 * bare-array shape. Returns null for missing, malformed, or empty scripts.
 */
export function parsePodcastScript(raw: string | null): PodcastScript | null {
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  // Legacy shape — a bare array of lines, no metadata.
  if (Array.isArray(parsed)) {
    const lines = parsed.filter(isPodcastLine);
    if (lines.length === 0) return null;
    return { version: 1, lines, generatedAt: "", editedAt: null };
  }

  if (typeof parsed !== "object" || parsed === null) return null;
  const envelope = parsed as Record<string, unknown>;
  if (!Array.isArray(envelope.lines)) return null;

  const lines = envelope.lines.filter(isPodcastLine);
  if (lines.length === 0) return null;

  return {
    version: 1,
    lines,
    generatedAt: typeof envelope.generatedAt === "string" ? envelope.generatedAt : "",
    editedAt: typeof envelope.editedAt === "string" ? envelope.editedAt : null,
  };
}

/** Spoken-word estimate for the header. Broadcast narration runs ~150 wpm. */
export function estimateDurationMinutes(lines: PodcastLine[]): number {
  const words = lines.reduce((n, l) => n + l.text.trim().split(/\s+/).filter(Boolean).length, 0);
  return Math.max(1, Math.round(words / 150));
}
