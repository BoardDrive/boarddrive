/**
 * Shared contract for the policy-library LLM calls.
 *
 * The policy feature needs two model interactions — detect policy headings in a
 * manual, and answer a question from retrieved excerpts — and both are plain
 * "system + user → text". Rather than adding two task-specific functions to all
 * four provider modules, each provider implements one generic
 * `completePolicyPrompt`, and the policy-specific prompt construction and
 * response parsing live in src/ee/policies/.
 */
import type { AiFeature } from "./reporting-tags";

export interface PolicyCompletionRequest {
  system: string;
  user: string;
  /**
   * "lite" for the structural heading pass (a mechanical extraction run many
   * times over a long manual), "full" for answer synthesis.
   */
  tier: "lite" | "full";
  maxOutputTokens: number;
  /** Short label for the provider usage log line. */
  label: string;
  /**
   * Which feature this call is billed to in the gateway usage report. Explicit
   * rather than derived from `tier`, so the reporting dimension stays readable
   * and survives a future third policy interaction that reuses an existing tier.
   */
  feature: AiFeature;
}

/**
 * Parse a JSON object out of a model response, tolerating code fences and
 * surrounding prose. Returns null when nothing parseable is present — callers
 * treat that as "the model didn't answer" rather than throwing.
 */
export function parseJsonResponse<T>(raw: string): T | null {
  if (!raw) return null;
  let text = raw.trim();

  // Strip a leading fence (```json / ```) and its closing counterpart.
  if (text.startsWith("```")) {
    text = text.replace(/^```[a-zA-Z]*\s*/, "");
    if (text.endsWith("```")) text = text.slice(0, -3);
    text = text.trim();
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    // Fall back to the outermost {...} or [...] the response contains.
    const start = text.search(/[[{]/);
    if (start === -1) return null;
    const opener = text[start];
    const closer = opener === "{" ? "}" : "]";
    const end = text.lastIndexOf(closer);
    if (end <= start) return null;
    try {
      return JSON.parse(text.slice(start, end + 1)) as T;
    } catch {
      return null;
    }
  }
}
