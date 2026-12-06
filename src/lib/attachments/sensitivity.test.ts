import { describe, expect, it } from "vitest";
import {
  PRIVACY_CHECK_PROMPT,
  SENSITIVITY_CATEGORIES,
  SENSITIVITY_SUBJECTS,
  assessSensitivity,
  buildPrivacyDecisionRequest,
  decisionToJudgement,
  needsReview,
  parseFileSensitivity,
  parsePrivacyDecisionResponse,
  type FileSensitivity,
} from "./sensitivity";

const answer = (over: Partial<FileSensitivity> = {}): FileSensitivity => ({
  category: "student_record",
  subject: "named",
  reason: "Expulsion hearing report about one student",
  ...over,
});

describe("parseFileSensitivity", () => {
  it("accepts a well-formed answer and normalises case", () => {
    expect(
      parseFileSensitivity({ category: "Student_Record", subject: "NAMED", reason: " Discipline report " })
    ).toEqual({ category: "student_record", subject: "named", reason: "Discipline report" });
  });

  it("returns null for missing or unknown values rather than defaulting to none", () => {
    expect(parseFileSensitivity(null)).toBeNull();
    expect(parseFileSensitivity({ fileName: "x", description: "y" })).toBeNull();
    expect(parseFileSensitivity({ category: "secret", subject: "named" })).toBeNull();
    expect(parseFileSensitivity({ category: "none", subject: "everyone" })).toBeNull();
  });

  it("strips placeholders that leak into the reason", () => {
    const parsed = parseFileSensitivity({
      category: "personnel_record",
      subject: "named",
      reason: "Remediation plan for [PERSON_1], a tenured teacher",
    });
    expect(parsed?.reason).toBe("Remediation plan for a person, a tenured teacher");
    expect(parsed?.reason).not.toMatch(/\[/);
  });

  it("tolerates a missing reason", () => {
    expect(parseFileSensitivity({ category: "none", subject: "n/a" })?.reason).toBe("");
  });
});

describe("assessSensitivity", () => {
  it("is unknown — and so needs review — when the file had no text", () => {
    const a = assessSensitivity({ hasText: false, model: null, piiCounts: null });
    expect(a.level).toBe("unknown");
    expect(needsReview(a.level)).toBe(true);
  });

  it("is unknown when there is text but no model answer and no strong identifier", () => {
    expect(assessSensitivity({ hasText: true, model: null, piiCounts: { PERSON: 40 } }).level).toBe("unknown");
  });

  it("does not flag names alone — an honor roll is all names", () => {
    const a = assessSensitivity({
      hasText: true,
      model: answer({ category: "none", subject: "n/a", reason: "" }),
      piiCounts: { PERSON: 300 },
    });
    expect(a).toEqual({ level: "low", reasons: [] });
    expect(needsReview(a.level)).toBe(false);
  });

  it("maps how the subject is identified onto the level", () => {
    const level = (subject: FileSensitivity["subject"]) =>
      assessSensitivity({ hasText: true, model: answer({ subject }), piiCounts: { PERSON: 1 } }).level;
    expect(level("named")).toBe("high");
    expect(level("indirect")).toBe("review");
    expect(level("anonymous")).toBe("low");
    // A protected category with no subject answer is incoherent: ask.
    expect(level("n/a")).toBe("review");
  });

  it("doesn't say a file names a person when no name was found in it", () => {
    // A store receipt read as someone's private finances: still stopped, but
    // not described as naming anyone.
    const a = assessSensitivity({
      hasText: true,
      model: answer({ category: "personal_financial", subject: "named", reason: "" }),
      piiCounts: { EMAIL_ADDRESS: 1 },
    });
    expect(a.level).toBe("review");
    expect(a.reasons).toEqual(["Looks like an individual's private financial information (the person may be identifiable)"]);
    // A strong identifier is a direct identifier: "named" stands.
    expect(
      assessSensitivity({
        hasText: true,
        model: answer({ subject: "named" }),
        piiCounts: { US_SOCIAL_SECURITY_NUMBER: 1 },
      }).level,
    ).toBe("high");
  });

  it("raises a clean answer to review on a strong local identifier", () => {
    const a = assessSensitivity({
      hasText: true,
      model: answer({ category: "none", subject: "n/a", reason: "" }),
      piiCounts: { US_SOCIAL_SECURITY_NUMBER: 1, PERSON: 2 },
    });
    expect(a.level).toBe("review");
    expect(a.reasons).toEqual(["Contains what looks like a Social Security number"]);
  });

  it("uses local identifiers alone when the model gave no answer", () => {
    expect(
      assessSensitivity({ hasText: true, model: null, piiCounts: { DATE_OF_BIRTH: 1 } }).level
    ).toBe("review");
  });

  it("falls back to a category label when the model gave no reason", () => {
    const a = assessSensitivity({ hasText: true, model: answer({ reason: "" }), piiCounts: null });
    expect(a.reasons[0]).toBe("Looks like a student record (names the person)");
  });
});

describe("llm prompt", () => {
  it("names every category and subject value the parser accepts", () => {
    for (const v of [...SENSITIVITY_CATEGORIES, ...SENSITIVITY_SUBJECTS]) {
      expect(PRIVACY_CHECK_PROMPT).toContain(v);
    }
    expect(PRIVACY_CHECK_PROMPT).toContain("{{fileName}}");
  });
});

describe("decision model", () => {
  const response = (noul: number, category: Record<string, number>, subject: Record<string, number>) => ({
    answers: {
      confidential: { noul },
      category: { probabilities: category },
      subject: { probabilities: subject },
    },
  });

  it("asks one yes/no and two choices over the same document, offering every category and subject", () => {
    const req = buildPrivacyDecisionRequest({ fileName: "Report.pdf", document: "text" });
    expect(req.state).toEqual({ fileName: "Report.pdf", document: "text" });
    expect(req.questions.confidential.type).toBe("noul");
    expect(Object.keys(req.questions.category.criteria).sort()).toEqual([...SENSITIVITY_CATEGORIES].sort());
    expect(Object.keys(req.questions.subject.criteria).sort()).toEqual(
      ["anonymous", "indirect", "named", "not_applicable"]
    );
  });

  it("parses the answer and maps labels back", () => {
    const d = parsePrivacyDecisionResponse(
      response(0.92, { student_record: 0.8, none: 0.1, bogus: 0.1 }, { named: 0.7, not_applicable: 0.3 })
    );
    expect(d).toEqual({
      confidential: 0.92,
      category: { student_record: 0.8, none: 0.1 },
      subject: { named: 0.7, "n/a": 0.3 },
    });
  });

  it("is null without the yes/no, which the decision rests on", () => {
    expect(parsePrivacyDecisionResponse({ answers: { category: { probabilities: { none: 1 } } } })).toBeNull();
    expect(parsePrivacyDecisionResponse(null)).toBeNull();
  });

  it("is none below the threshold whatever the choices say", () => {
    const d = parsePrivacyDecisionResponse(response(0.1, { student_record: 0.9 }, { named: 0.9 }))!;
    expect(decisionToJudgement(d, 0.3)).toEqual({ category: "none", subject: "n/a", reason: "" });
  });

  it("takes the likeliest protected kind above it, setting none aside", () => {
    const d = parsePrivacyDecisionResponse(
      response(0.6, { none: 0.5, personnel_record: 0.3, health: 0.2 }, { named: 0.6, anonymous: 0.4 })
    )!;
    expect(decisionToJudgement(d, 0.3)).toEqual({ category: "personnel_record", subject: "named", reason: "" });
  });

  it("reads a contradictory 'anonymous' as indirect, so it still stops for review", () => {
    const d = parsePrivacyDecisionResponse(response(0.8, { student_record: 1 }, { anonymous: 0.9, named: 0.1 }))!;
    const j = decisionToJudgement(d, 0.3);
    expect(j.subject).toBe("indirect");
    expect(assessSensitivity({ hasText: true, model: j, piiCounts: {} }).level).toBe("review");
  });
});
