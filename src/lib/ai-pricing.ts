/**
 * What a model call cost, for display.
 *
 * The command panel shows the model, the wall time and the price under each
 * answer, so a district can see what asking costs before they let their office
 * lean on it. That is the whole scope: this is a **display estimate**, not
 * accounting. Nothing bills off it, nothing gates off it, and the durable
 * spend control remains the per-tenant daily request cap in `ai-quota.ts`.
 *
 * Two deliberate weaknesses, both of which argue for showing nothing rather
 * than showing a confident wrong number:
 *
 *  - **The table is hand-maintained list pricing and will go stale.** Provider
 *    prices change without warning us. A model that is not in the table
 *    returns `null` and the panel omits the price entirely — a missing figure
 *    is honest, a stale one quietly isn't. When the platform points
 *    `aiModelLite` at something new, that is exactly what happens until
 *    someone adds a row here.
 *  - **It ignores prompt caching and any gateway discount**, so a cached
 *    repeat call reads dearer here than it was. The number is an upper bound
 *    on the list price of one call, and the panel says "about".
 */

/** USD per million tokens, list price, keyed by the gateway's model id. */
const PRICES: Readonly<Record<string, { input: number; output: number }>> = {
  "anthropic/claude-haiku-4.5": { input: 1, output: 5 },
  "anthropic/claude-sonnet-4.6": { input: 3, output: 15 },
  "anthropic/claude-sonnet-5": { input: 2, output: 10 },
  "anthropic/claude-sonnet-5.5": { input: 2, output: 10 },
  // Standard speed. Faster inference on this same model id costs roughly
  // double — requested per-call via providerOptions.gateway.speed: "fast",
  // not a different model id — and this table has no notion of that
  // dimension: nothing in this codebase sets `speed` today, so every call
  // runs (and is correctly priced) at standard. If that ever changes, this
  // row needs to become speed-aware or it will silently under-report the
  // fast tier's cost rather than say "unknown" — worth a look before adding
  // a `speed` option anywhere.
  "openai/gpt-5.6-luna": { input: 0.2, output: 1.2 },
};

export interface TokenUsage {
  inputTokens?: number | null;
  outputTokens?: number | null;
}

/**
 * Estimated list cost of one call, in USD.
 *
 * `null` when the model is not in the table or the provider reported no usage
 * — both cases mean "we do not know", and the caller must render nothing
 * rather than a zero.
 */
export function estimateCostUsd(model: string, usage: TokenUsage): number | null {
  const price = PRICES[model];
  if (!price) return null;
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  // No usage reported at all is unknown, not free.
  if (input === 0 && output === 0) return null;
  return (input * price.input + output * price.output) / 1_000_000;
}

/**
 * A price a person can read at a glance.
 *
 * These calls land well under a cent, and "$0.00" would read as free, so
 * anything below a hundredth of a cent is shown as a ceiling instead.
 */
export function formatCostUsd(usd: number): string {
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

/** The last segment of a gateway model id — "anthropic/claude-haiku-4.5" is
 *  provider routing; "claude-haiku-4.5" is what the reader recognises. */
export function displayModelName(model: string): string {
  const slash = model.lastIndexOf("/");
  return slash === -1 ? model : model.slice(slash + 1);
}
