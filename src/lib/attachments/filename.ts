/**
 * Derive a safe Drive filename from a human-written description.
 *
 * Used on the declined-consent path, where the uploader supplies a sentence in
 * place of an AI-generated name. The uploaded filename is deliberately never
 * reused there: staff name files after their subject ("Ellery_Marcus_referral"),
 * and the stored fileName is interpolated into every meeting-level prompt.
 *
 * Callers must redact the text BEFORE calling this — slugifying does not
 * remove personal information, it only makes it filesystem-safe.
 */
const MAX_FILENAME_WORDS = 8;
const MAX_FILENAME_CHARS = 60;

/**
 * Build the stored name and description for an attachment whose owner declined
 * AI processing.
 *
 * The typed sentence is optional. When it is blank we fall back to the file's
 * own uploaded name — but only after redaction, because staff routinely name
 * files after their subject ("Ellery_Marcus_referral.pdf") and the stored
 * fileName is interpolated into every meeting-level prompt. Redacting first
 * keeps the useful part ("referral") and drops the identifying part, which is
 * strictly better than discarding the name for a generic placeholder.
 *
 * `redact` must be the same redaction pass used on file contents; it is passed
 * in rather than imported so this stays usable from the OSS build.
 */
export async function deriveDeclinedNaming(opts: {
  typed?: string;
  originalFileName: string;
  redact: (text: string) => Promise<string>;
  /**
   * Optional: turn the redacted sentence into a clean filename + description
   * via the model. Receives ONLY the already-redacted sentence — never the
   * document, and never the uploaded filename.
   *
   * Returning null (or omitting this entirely, as the OSS build does) falls
   * back to slugifying the sentence locally. That fallback is why this is
   * allowed to fail: declining AI on a document must never make the upload
   * itself fail.
   */
  refine?: (redacted: string) => Promise<{ fileName: string; description: string } | null>;
}): Promise<{ base: string; description: string | null; refined: boolean }> {
  const typed = (opts.typed ?? "").trim();

  if (typed) {
    const safe = await opts.redact(typed);
    if (safe && opts.refine) {
      const refined = await opts.refine(safe);
      if (refined) {
        return {
          base: slugifyForFileName(refined.fileName) || "Attachment",
          description: refined.description,
          refined: true,
        };
      }
    }
    return {
      base: slugifyForFileName(safe) || "Attachment",
      description: safe || null,
      refined: false,
    };
  }

  const stem = opts.originalFileName.replace(/\.[^./\\]+$/, "");
  const safeStem = await opts.redact(stem);
  // Nothing is sent here — with no typed sentence there is no human-authored
  // text to send, and the uploaded filename is never a candidate: the whole
  // point of declining was to keep this document's identifiers local.
  // No description either: a filename is a label, not a description, and
  // inventing one would misrepresent it as something a human wrote.
  return { base: slugifyForFileName(safeStem) || "Attachment", description: null, refined: false };
}

export function slugifyForFileName(text: string): string {
  let cleaned = text
    // Redaction placeholders ("[PERSON_1]") carry no meaning in a filename.
    .replace(/\[[A-Z_]+_\d+\]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "";

  // Removing a placeholder often strands the word that introduced it —
  // "Referral packet for [PERSON_1]" would otherwise become "Referral Packet
  // For". Drop trailing connectives so the name reads as a label.
  const TRAILING_STOPWORDS = /\s+(?:for|of|to|by|re|about|from|with|and|the|a|an|on|in)$/i;
  while (TRAILING_STOPWORDS.test(cleaned)) {
    cleaned = cleaned.replace(TRAILING_STOPWORDS, "");
  }
  if (!cleaned) return "";

  const words = cleaned.split(" ").slice(0, MAX_FILENAME_WORDS);
  let out = words.join(" ");
  if (out.length > MAX_FILENAME_CHARS) {
    out = out.slice(0, MAX_FILENAME_CHARS).replace(/\s+\S*$/, "");
  }
  // Title-case so a typed sentence reads like a filename rather than prose.
  return out
    .split(" ")
    .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ")
    .trim();
}

/**
 * A log-safe stand-in for an uploaded filename.
 *
 * An uploaded filename is PII in this product — staff name files after their
 * subject ("Ellery_Marcus_referral.pdf"), which is the whole reason the stored
 * name is derived rather than kept. Interpolating the raw name into a
 * `console.*` call quietly re-published it to log retention, where none of the
 * redaction that guards the database and the prompts applies.
 *
 * Diagnostics only ever needed the file's shape, so that is all this returns.
 * Pass the attachment id alongside it when the caller has one; an id is a
 * stable handle into the row without naming anything.
 */
export function fileLogLabel(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  const ext =
    dot > 0 && dot < fileName.length - 1
      ? fileName.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "")
      : "";
  return ext ? `<.${ext} file>` : "<file>";
}
