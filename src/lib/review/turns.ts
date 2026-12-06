/**
 * The conversation the review page posts: text turns only (the tool calls of
 * earlier answers are not resent; the model calls again what it needs), user
 * and assistant alternating, ending with the user's question.
 */

export interface ReviewTurn {
  role: "user" | "assistant";
  content: string;
}

export const MAX_TURNS = 40;
export const MAX_TURN_CHARS = 20_000;

/** The conversation from the client: alternating text turns, ending with the user's. */
export function checkTurns(body: unknown): { ok: true; turns: ReviewTurn[] } | { ok: false; error: string } {
  const turns = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(turns) || turns.length === 0) {
    return { ok: false, error: "messages must be a non-empty array" };
  }
  if (turns.length > MAX_TURNS) {
    return { ok: false, error: `At most ${MAX_TURNS} messages; start a new conversation` };
  }
  const out: ReviewTurn[] = [];
  for (const t of turns) {
    const role = (t as { role?: unknown })?.role;
    const content = (t as { content?: unknown })?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string" || !content.trim()) {
      return { ok: false, error: "each message needs role user|assistant and non-empty content" };
    }
    if (content.length > MAX_TURN_CHARS) {
      return { ok: false, error: `A message is longer than ${MAX_TURN_CHARS} characters` };
    }
    out.push({ role, content });
  }
  if (out[out.length - 1].role !== "user") {
    return { ok: false, error: "The last message must be the user's" };
  }
  return { ok: true, turns: out };
}

