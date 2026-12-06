/**
 * Extra raw characters redacted past the requested length, then trimmed off
 * the redacted end. Longer than any entity the redactor matches (an address is
 * at most 254), so an entity split by the cut never survives into the result.
 */
export const REDACT_HEAD_MARGIN = 500;

/**
 * Redact only the first `maxChars` of `text`, for a consumer that needs just
 * the head of a long document.
 *
 * Cutting raw text can split an entity ("555-12", "Jane Smi"), and a fragment
 * can slip past the patterns — something slicing AFTER redacting the whole
 * text never risked. So the window runs REDACT_HEAD_MARGIN past the budget and
 * that much is dropped from the END of the redacted output. The text after the
 * last redacted span comes through verbatim, so an undetected fragment at the
 * cut always sits in that dropped tail. The result can come out shorter than
 * `maxChars` when redaction shrank the window; it is never longer.
 *
 * `redact` must fail closed (as `redactPii` does): a throw propagates, and
 * nothing is returned.
 */
export async function redactHead(
  text: string,
  maxChars: number,
  redact: (text: string) => Promise<string>
): Promise<string> {
  const window = text.slice(0, maxChars + REDACT_HEAD_MARGIN);
  const redacted = await redact(window);
  const safe =
    window.length < text.length
      ? redacted.slice(0, Math.max(0, redacted.length - REDACT_HEAD_MARGIN))
      : redacted;
  return safe.slice(0, maxChars);
}
