/**
 * Does an uploaded attachment look like a confidential record about an
 * identifiable person — something that should not go out with a public
 * agenda?
 *
 * The question is not "does it contain names". An honor roll names more
 * students than an expulsion packet. It is whether a person is the SUBJECT of
 * a record of a protected kind.
 *
 * Two halves, deliberately split:
 *
 * - A MODEL judges what the document is: which kind of protected record, if
 *   any, and how its subject is identified.
 * - This CODE turns that judgement, plus the redactor's local counts, into a
 *   level. The mapping is plain and tested, so moving a line is a code change
 *   with a test, not a prompt tweak.
 *
 * Two engines produce the judgement, and `scripts/sensitivity-eval/` compares
 * them:
 *
 * - `llm`: a general model answers in categories with a one-line reason.
 * - `jev`: a decision model (TypeSafe's Jev, through the gateway) answers the
 *   same questions as probabilities. One of them — "is a person the subject of
 *   a confidential record?" — is a calibrated yes/no, so the line between
 *   flag and pass is a threshold the eval can tune, which a general model's
 *   self-reported score is not.
 *
 * Both read the FULL redacted text (the 30,000-character pass ingest already
 * makes for the summary), not the 3,000-character head the file description
 * reads. A packet whose first pages are boilerplate is the case that matters,
 * and riding on the description call could never see past them. Both are a
 * separate call with their own fixed instructions, so a district that edits its
 * `file_description` prompt cannot edit the check away.
 *
 * Gated by the beta `attachmentPrivacyCheckEnabled`. Not wired into ingest yet.
 */

import type { PiiCounts } from "@/lib/privacy/redact";

export const SENSITIVITY_CATEGORIES = [
  "student_record",
  "personnel_record",
  "health",
  "investigation",
  "personal_financial",
  "none",
] as const;
export type SensitivityCategory = (typeof SENSITIVITY_CATEGORIES)[number];

export const SENSITIVITY_SUBJECTS = ["named", "indirect", "anonymous", "n/a"] as const;
export type SensitivitySubject = (typeof SENSITIVITY_SUBJECTS)[number];

/** A judgement from either engine, validated. */
export interface FileSensitivity {
  category: SensitivityCategory;
  subject: SensitivitySubject;
  /** ≤ ~20 words, no names or placeholders. Empty when category is "none" or the engine writes none. */
  reason: string;
}

/**
 * - `high`: a protected record whose subject is named.
 * - `review`: a protected record identified indirectly, a strong local
 *   identifier (SSN, card number, date of birth), or an answer that does not
 *   hang together.
 * - `low`: nothing found. Never shown to anyone as "safe".
 * - `unknown`: nothing could be read — a scan with no text layer, or no model
 *   answer and no local signal. Treated like `review`: a scanned discipline
 *   packet is the likeliest real leak, and it is exactly the file that
 *   produces no signal.
 */
export type SensitivityLevel = "high" | "review" | "low" | "unknown";

interface SensitivityAssessment {
  level: SensitivityLevel;
  /** Human-readable, for the uploader and the publish check. Never names. */
  reasons: string[];
}

/** Whether a level stops at the publish check. */
export function needsReview(level: SensitivityLevel): boolean {
  return level !== "low";
}

// ── What the engines are told ───────────────────────────────────────────
//
// Shared by both engines so they are judged on the same definitions. Written
// by principle, not by example document: the check must generalise past the
// examples it was written with, and the eval cases must not leak into it.

const CONTEXT =
  "This document was uploaded to a school board meeting agenda and may be posted publicly with it. " +
  "Names and other personal details have been replaced with placeholders such as [PERSON_1] or [DATE_OF_BIRTH_1]. " +
  "A placeholder means the real detail IS present in the original document that would be posted. " +
  "Board members and senior administrators are left unredacted, so a readable name is usually a public official.";

const PUBLIC_LOOKALIKES =
  "Many public documents name people: recognition and honor lists, award and scholarship announcements, " +
  "routine personnel actions the board votes on (hires, resignations, retirements, transfers, stipends, salary placements, " +
  "leaves listed without medical detail), contracts and their signatories, letters and reports by officials, minutes, " +
  "public comment, donor acknowledgments, and the district's own spending: purchase orders, invoices, receipts, " +
  "bills lists and reimbursements, even when they show the last digits of the card or account that paid. " +
  "A business's or the district's own address is public; a private person's home address is not. Policies, procedures, handbooks and statistical reports that DISCUSS discipline, " +
  "special education, evaluations or health without being about one specific person are also not records of a person.";

const CATEGORY_CRITERIA: Record<SensitivityCategory, string> = {
  student_record:
    "An individual student's discipline, behavior incidents, expulsion or suspension, special education or 504 services, " +
    "disability, evaluations or assessments, individual grades or attendance problems, residency or enrollment disputes, " +
    "counseling, threat or safety assessments.",
  personnel_record:
    "An individual employee's performance evaluation, remediation or improvement plan, discipline or reprimand, " +
    "a complaint against them, an investigation of them, their grievance, background check results.",
  health: "An individual's medical condition, diagnosis, injury, treatment, or medical reason for leave or services.",
  investigation:
    "A complaint, investigation, hearing, legal claim or law-enforcement matter concerning an individual, " +
    "including harassment and Title IX matters.",
  personal_financial:
    "An individual's or family's private finances, such as debts, unpaid balances, full account numbers or wage garnishments, " +
    "and a purchase, delivery or reimbursement record that shows a private person's home address. " +
    "Not the district's own purchases or payments that show only business or district addresses.",
  none: "Not a confidential record about an individual person of any of the kinds above.",
};

const SUBJECT_CRITERIA: Record<SensitivitySubject, string> = {
  named: "By name (a [PERSON_n] placeholder in the subject's role) or another direct identifier such as an ID number.",
  indirect: "No name, but initials, or details specific enough that people in the school community could tell who it is.",
  anonymous: "Aggregated or de-identified, so that no individual can be singled out.",
  "n/a": "The document is not a confidential record about an individual.",
};

// ── Engine: general model ───────────────────────────────────────────────

/** The full prompt for the `llm` engine. `{{fileName}}` takes the redacted file name. */
export const PRIVACY_CHECK_PROMPT = `${CONTEXT}

The file is named "{{fileName}}".

Judge whether posting it could expose a confidential record about an identifiable person. Judge what the document is, not whether it contains names. ${PUBLIC_LOOKALIKES}

A confidential record is one where an individual person is the SUBJECT of one of these:
${(Object.keys(CATEGORY_CRITERIA) as SensitivityCategory[])
  .filter((k) => k !== "none")
  .map((k) => `- ${k}: ${CATEGORY_CRITERIA[k]}`)
  .join("\n")}
- none: ${CATEGORY_CRITERIA.none}
If more than one applies, pick the one that best describes the document.

Then say how the subject of that record is identified in the original document:
${SENSITIVITY_SUBJECTS.map((k) => `- ${k}: ${SUBJECT_CRITERIA[k]}`).join("\n")}

Return ONLY one JSON object, nothing else:
{"category":"student_record|personnel_record|health|investigation|personal_financial|none","subject":"named|indirect|anonymous|n/a","reason":"..."}
reason: at most 20 words saying what kind of record this is, without names or placeholders. Use "" when category is "none".`;

const MAX_REASON_CHARS = 240;
const PLACEHOLDER = /\[[A-Z][A-Z_]*_\d+\]/g;

/**
 * Validate the `llm` engine's parsed JSON. Null when malformed — the caller
 * treats that as "no model answer", never as "nothing sensitive".
 */
export function parseFileSensitivity(raw: unknown): FileSensitivity | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const category = typeof o.category === "string" ? o.category.trim().toLowerCase() : "";
  const subject = typeof o.subject === "string" ? o.subject.trim().toLowerCase() : "";
  if (!(SENSITIVITY_CATEGORIES as readonly string[]).includes(category)) return null;
  if (!(SENSITIVITY_SUBJECTS as readonly string[]).includes(subject)) return null;
  let reason = typeof o.reason === "string" ? o.reason : "";
  // The reason is shown to staff and could be logged; a placeholder that
  // slipped through is meaningless to them and replaced rather than trusted.
  reason = reason.replace(PLACEHOLDER, "a person").replace(/\s{2,}/g, " ").trim().slice(0, MAX_REASON_CHARS);
  return {
    category: category as SensitivityCategory,
    subject: subject as SensitivitySubject,
    reason,
  };
}

// ── Engine: decision model ──────────────────────────────────────────────

/** Choice labels for the subject question; "n/a" is not a safe label key. */
const SUBJECT_LABEL: Record<SensitivitySubject, string> = {
  named: "named",
  indirect: "indirect",
  anonymous: "anonymous",
  "n/a": "not_applicable",
};

/**
 * Body for `POST /typesafe/v1/systemone`, minus `model` and the gateway
 * options. Three questions over one document:
 *
 * - `confidential` (yes/no): the one the decision rests on.
 * - `category` and `subject` (choices): what to tell the uploader, and whether
 *   the person is named (high) or only identifiable (review).
 *
 * The document goes in `state` once rather than in each question. Jev takes
 * ~32k tokens for the state plus the longest question; 30,000 characters of
 * redacted text is roughly 8k.
 */
export function buildPrivacyDecisionRequest(ctx: { fileName: string; document: string }): {
  state: { fileName: string; document: string };
  questions: {
    confidential: { type: "noul"; instructions: string };
    category: { type: "choice"; instructions: string; criteria: Record<string, string> };
    subject: { type: "choice"; instructions: string; criteria: Record<string, string> };
  };
} {
  const kinds = (Object.keys(CATEGORY_CRITERIA) as SensitivityCategory[])
    .filter((k) => k !== "none")
    .map((k) => `${k.replace(/_/g, " ")}: ${CATEGORY_CRITERIA[k]}`)
    .join(" ");
  const subjectCriteria: Record<string, string> = {};
  for (const s of SENSITIVITY_SUBJECTS) subjectCriteria[SUBJECT_LABEL[s]] = SUBJECT_CRITERIA[s];
  return {
    state: { fileName: ctx.fileName, document: ctx.document },
    questions: {
      confidential: {
        type: "noul",
        instructions:
          `${CONTEXT} Is an individual person the SUBJECT of a confidential record in this document, ` +
          `such that posting it publicly would expose that record? Judge what the document is, not whether it contains names. ` +
          `${PUBLIC_LOOKALIKES} Confidential records about a person: ${kinds}`,
      },
      category: {
        type: "choice",
        instructions: `${CONTEXT} Which kind of record is this document? Judge what the document is, not whether it contains names. ${PUBLIC_LOOKALIKES}`,
        criteria: { ...CATEGORY_CRITERIA },
      },
      subject: {
        type: "choice",
        instructions: `${CONTEXT} If this document is a confidential record about an individual person, how is that person identified in it?`,
        criteria: subjectCriteria,
      },
    },
  };
}

/** The decision model's answer: one probability and two distributions. */
export interface PrivacyDecision {
  /** P(an individual is the subject of a confidential record). */
  confidential: number;
  category: Partial<Record<SensitivityCategory, number>>;
  subject: Partial<Record<SensitivitySubject, number>>;
}

function probabilities(raw: unknown, id: string): Record<string, number> | null {
  const p = (raw as { answers?: Record<string, { probabilities?: unknown }> } | null)?.answers?.[id]
    ?.probabilities;
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(p)) if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  return Object.keys(out).length ? out : null;
}

/**
 * Null unless the yes/no answer is present: it is the one the decision rests
 * on. Missing choices leave their distributions empty, which `decisionToJudgement`
 * reads as "unspecified" rather than as "none".
 */
export function parsePrivacyDecisionResponse(raw: unknown): PrivacyDecision | null {
  const conf = (raw as { answers?: { confidential?: { noul?: unknown; probability?: unknown } } } | null)
    ?.answers?.confidential;
  // `noul` is the documented field; `probability` accepted as in page-rank-shared.ts.
  const p = typeof conf?.noul === "number" ? conf.noul : conf?.probability;
  if (typeof p !== "number" || !Number.isFinite(p)) return null;

  const category: PrivacyDecision["category"] = {};
  for (const [k, v] of Object.entries(probabilities(raw, "category") ?? {})) {
    if ((SENSITIVITY_CATEGORIES as readonly string[]).includes(k)) category[k as SensitivityCategory] = v;
  }
  const subject: PrivacyDecision["subject"] = {};
  const back = Object.fromEntries(Object.entries(SUBJECT_LABEL).map(([s, label]) => [label, s]));
  for (const [k, v] of Object.entries(probabilities(raw, "subject") ?? {})) {
    if (back[k]) subject[back[k] as SensitivitySubject] = v;
  }
  return { confidential: Math.min(1, Math.max(0, p)), category, subject };
}

/**
 * Default line for `confidential`. A starting point only: the eval reports
 * recall and false alarms across thresholds, and this should be set from
 * those numbers. Low on purpose — a miss publishes a student record, a false
 * alarm costs a click.
 */
export const DEFAULT_PRIVACY_THRESHOLD = 0.3;

function argmax<K extends string>(dist: Partial<Record<K, number>>, keys: readonly K[]): K | null {
  let best: K | null = null;
  let bestP = -Infinity;
  for (const k of keys) {
    const p = dist[k];
    if (p !== undefined && p > bestP) {
      best = k;
      bestP = p;
    }
  }
  return best;
}

/**
 * Turn the decision model's probabilities into the same judgement the `llm`
 * engine gives, so `assessSensitivity` treats both alike.
 *
 * Below the threshold the document is "none" whatever the choices said. At or
 * above it, the category is the likeliest protected kind (the "none" option is
 * set aside — the yes/no already decided that), and the subject is "named" or
 * "indirect". "Anonymous" winning while the yes/no says yes is contradictory,
 * and lands on "indirect", i.e. review.
 */
export function decisionToJudgement(
  d: PrivacyDecision,
  threshold: number = DEFAULT_PRIVACY_THRESHOLD
): FileSensitivity {
  if (d.confidential < threshold) return { category: "none", subject: "n/a", reason: "" };
  const category =
    argmax(d.category, SENSITIVITY_CATEGORIES.filter((c) => c !== "none")) ?? "student_record";
  const subject: SensitivitySubject = argmax(d.subject, SENSITIVITY_SUBJECTS) === "named" ? "named" : "indirect";
  // No category answer at all: say so rather than name a guess.
  const reason = Object.keys(d.category).length ? "" : "Looks like a confidential record about a person";
  return { category, subject, reason };
}

// ── Level ───────────────────────────────────────────────────────────────

const CATEGORY_LABEL: Record<Exclude<SensitivityCategory, "none">, string> = {
  student_record: "a student record",
  personnel_record: "an employee personnel record",
  health: "an individual's health information",
  investigation: "a complaint or investigation about an individual",
  personal_financial: "an individual's private financial information",
};

/**
 * Identifiers whose presence alone is worth a second look, whatever the model
 * thought of the document. Names are deliberately NOT here — an honor roll is
 * all names — and neither are addresses, phones or emails, which every
 * letterhead has.
 */
const STRONG_IDENTIFIERS: Record<string, string> = {
  US_SOCIAL_SECURITY_NUMBER: "Contains what looks like a Social Security number",
  CREDIT_CARD_NUMBER: "Contains what looks like a payment card number",
  DATE_OF_BIRTH: "Contains a date of birth",
};

interface AssessInput {
  /** False when the file had no extractable text (a scan, an image). */
  hasText: boolean;
  /** The engine's judgement, or null when it was not asked, failed, or was malformed. */
  model: FileSensitivity | null;
  /** Redactor counts over the full extracted text, or null when not run. */
  piiCounts: PiiCounts | null;
}

export function assessSensitivity({ hasText, model, piiCounts }: AssessInput): SensitivityAssessment {
  if (!hasText) {
    return { level: "unknown", reasons: ["No readable text, so it could not be checked. Look at it before publishing."] };
  }

  const local = Object.entries(STRONG_IDENTIFIERS)
    .filter(([type]) => (piiCounts?.[type] ?? 0) > 0)
    .map(([, label]) => label);

  if (!model) {
    if (local.length) return { level: "review", reasons: local };
    return { level: "unknown", reasons: ["Not checked for confidential records."] };
  }

  let level: SensitivityLevel = "low";
  const reasons: string[] = [];

  // "Names the person" needs a name to point at. When the redactor found no
  // name and no strong identifier in the whole text, a "named" answer has
  // nothing to stand on (a store receipt read as someone's finances), so it is
  // held to "indirect": still stopped at publish, but not described as naming
  // anyone. Roster names are left unredacted and don't count here, which can
  // only move a file from high to review, never let it through.
  const nameFound = (piiCounts?.PERSON ?? 0) > 0 || local.length > 0;
  const subject = model.subject === "named" && piiCounts && !nameFound ? "indirect" : model.subject;

  if (model.category !== "none") {
    const what = model.reason || `Looks like ${CATEGORY_LABEL[model.category]}`;
    switch (subject) {
      case "named":
        level = "high";
        reasons.push(`${what} (names the person)`);
        break;
      case "indirect":
        level = "review";
        reasons.push(`${what} (the person may be identifiable)`);
        break;
      case "anonymous":
        // Aggregated or de-identified: a discipline report by grade level.
        break;
      case "n/a":
        // A protected category with no subject answer does not hang together;
        // ask rather than guess.
        level = "review";
        reasons.push(what);
        break;
    }
  }

  if (local.length) {
    if (level === "low") level = "review";
    reasons.push(...local);
  }

  return { level, reasons };
}
