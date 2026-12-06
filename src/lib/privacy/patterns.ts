/**
 * Deterministic PII pattern recognizers.
 *
 * Runs in-process — no network call, nothing leaves the process. That is the
 * point: the previous implementation sent the FULL UNREDACTED text to Google
 * Cloud DLP in order to redact it, which made the redaction step itself a
 * third-party disclosure. It also let redaction fail open on timeouts and
 * transport errors. Neither is possible here.
 *
 * Design rules learned from real board agendas:
 *
 *  - Do NOT redact bare dates or bare digit strings. An agenda is BUILT from
 *    dates and numbers: meeting dates, fiscal years, policy numbers, dollar
 *    amounts, vote tallies, and statute cites (5 ILCS 120/2(c)(9) is four
 *    numbers in a row). Blanket redaction destroys the document without
 *    catching a single name.
 *  - Anchor low-specificity patterns to context words instead. A nine-digit
 *    number after "SSN:" is an SSN; the same digits after "PO #" are not.
 *  - Names need NER, not regex — see ./names.ts.
 */

// Phone numbers are matched with the regexes below rather than
// libphonenumber-js. That library was the first choice, but every entry point
// (root, /min, /max) resolves to a metadata build that throws
// "Cannot read properties of undefined (reading 'hasOwnProperty')" under this
// project's static-import resolution — it only works via dynamic import. Since
// redaction now fails closed, an unreliable parser here would block uploads
// outright, so a dependency-free match is the safer trade.

export interface Span {
  start: number;
  end: number;
  type: string;
}

/** District-specific configuration. Ships empty; populated per deployment. */
export interface RedactionConfig {
  /**
   * Literal terms to always redact. Intended for neighborhood and subdivision
   * names, street names, and bus routes — the identifiers a district can
   * enumerate from its own attendance boundaries. Unlike a student roster,
   * this list is public geography and holds no student data, so maintaining
   * it creates no new sensitive record.
   */
  denyList: string[];
  /**
   * Literal terms that must survive redaction. District facility addresses,
   * school names, and the district's own name — all of which appear in every
   * agenda and are required content. Without this, address redaction eats the
   * meeting location out of every summary.
   */
  allowList: string[];
}

export const EMPTY_REDACTION_CONFIG: RedactionConfig = { denyList: [], allowList: [] };

const STREET_SUFFIX =
  "(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd|Boulevard|Ct|Court|Way|Pl|Place|Ter|Terrace|Cir|Circle|Pkwy|Parkway|Hwy|Highway)";

// Anchor words that turn an otherwise-ambiguous token into a date of birth.
const DOB_ANCHOR = "(?:DOB|D\\.O\\.B\\.|Date of Birth|Birth ?date|Born(?: on)?)";

const DATE_BODY =
  "(?:\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.? \\d{1,2},? \\d{4})";

interface Recognizer {
  type: string;
  regex: RegExp;
  /** Which capture group holds the value to redact. 0 = whole match. */
  group?: number;
  /** Extra validation; return false to reject a match. */
  validate?: (value: string) => boolean;
}

/** Luhn check — keeps order numbers and long IDs from being read as cards. */
function luhn(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const RECOGNIZERS: Recognizer[] = [
  {
    type: "EMAIL_ADDRESS",
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    type: "US_SOCIAL_SECURITY_NUMBER",
    // Anchored: a bare 9-digit run is far more often an ID or PO number.
    regex: /\b(?:SSN|S\.S\.N\.|Social Security(?: Number| No\.?)?)\s*[:#-]?\s*(\d{3}-?\d{2}-?\d{4})\b/gi,
    group: 1,
  },
  {
    type: "CREDIT_CARD_NUMBER",
    regex: /\b(?:\d[ -]?){13,19}\b/g,
    validate: luhn,
  },
  {
    type: "DATE_OF_BIRTH",
    // Only dates introduced by a birth-date anchor. Every other date in an
    // agenda (meeting, deadline, fiscal year) is left alone on purpose.
    regex: new RegExp(`${DOB_ANCHOR}\\s*[:#-]?\\s*(${DATE_BODY})`, "gi"),
    group: 1,
  },
  {
    type: "STREET_ADDRESS",
    regex: new RegExp(
      `\\b\\d{1,6}\\s+(?:[A-Z][A-Za-z0-9.'-]*\\s+){0,4}${STREET_SUFFIX}\\b\\.?(?:\\s*(?:Apt|Apartment|Unit|Ste|Suite|#)\\s*[A-Za-z0-9-]+)?`,
      "g"
    ),
  },
  {
    type: "PHONE_NUMBER",
    // Formatted numbers: parenthesized area code, or separators between groups.
    // A separator or parens is required so bare 10-digit runs (which in an
    // agenda are far more often IDs or amounts) are not swept up here.
    regex:
      /(?:\+?1[\s.-]?)?(?:\(\d{3}\)\s*|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?:\s*(?:x|ext\.?|extension)\s*\d{1,6})?\b/gi,
  },
  {
    type: "PHONE_NUMBER",
    // Bare 10-digit runs only when a phone context word introduces them.
    regex: /\b(?:phone|tel|telephone|cell|mobile|fax|call|contact)\s*[:#-]?\s*(\+?1?\d{10})\b/gi,
    group: 1,
  },
  {
    type: "US_ZIP_CODE",
    // Anchored to a preceding state abbreviation or city+comma so ordinary
    // 5-digit figures (amounts, counts, policy numbers) are not swept up.
    regex: /\b(?:[A-Z]{2}|,)\s+(\d{5}(?:-\d{4})?)\b/g,
    group: 1,
  },
];

function pushSpan(spans: Span[], start: number, end: number, type: string) {
  if (end > start) spans.push({ start, end, type });
}

/** Locate every literal term from a list, case-insensitively, on word bounds. */
function findLiterals(text: string, terms: string[], type: string): Span[] {
  const spans: Span[] = [];
  for (const raw of terms) {
    const term = raw.trim();
    if (!term) continue;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${escaped}\\b`, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      pushSpan(spans, m.index, m.index + m[0].length, type);
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  return spans;
}

/**
 * Find every pattern-detectable span. Does not perform replacement — callers
 * merge these with name spans and apply pseudonyms in one pass so numbering
 * stays consistent across detector types.
 */
export function findPatternSpans(text: string, config: RedactionConfig): Span[] {
  const spans: Span[] = [];

  for (const rec of RECOGNIZERS) {
    const re = new RegExp(rec.regex.source, rec.regex.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const groupIdx = rec.group ?? 0;
      const value = m[groupIdx];
      if (!value) {
        if (m.index === re.lastIndex) re.lastIndex++;
        continue;
      }
      if (rec.validate && !rec.validate(value)) {
        if (m.index === re.lastIndex) re.lastIndex++;
        continue;
      }
      // Offset to the captured group rather than the whole match, so the
      // anchor word ("DOB:", "SSN:") stays in the text and the summary keeps
      // its meaning — only the value is removed.
      const offset = groupIdx === 0 ? 0 : m[0].indexOf(value);
      const start = m.index + (offset < 0 ? 0 : offset);
      pushSpan(spans, start, start + value.length, rec.type);
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }

  spans.push(...findLiterals(text, config.denyList, "LOCATION"));

  return spans;
}

/**
 * Remove spans that fall inside an allowlisted term. Applied after all
 * detection so a district facility address survives even though the street
 * recognizer matched it.
 */
export function applyAllowList(text: string, spans: Span[], config: RedactionConfig): Span[] {
  if (config.allowList.length === 0) return spans;
  const allowed = findLiterals(text, config.allowList, "ALLOW");
  if (allowed.length === 0) return spans;
  return spans.filter(
    (s) => !allowed.some((a) => s.start >= a.start && s.end <= a.end)
  );
}
