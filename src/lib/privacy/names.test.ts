import { describe, it, expect } from "vitest";
import { CompromiseNameDetector } from "./names";
import { deriveDeclinedNaming } from "@/lib/attachments/filename";

const detector = new CompromiseNameDetector();

/** Redact with the real detector — no fake that matches a literal name. */
async function redactNames(text: string): Promise<string> {
  const spans = await detector.detect(text, []);
  let out = text;
  for (const s of [...spans].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, s.start) + "[PERSON_1]" + out.slice(s.end);
  }
  return out;
}

describe("CompromiseNameDetector on underscore-joined filenames", () => {
  it.each([
    ["Jennifer_Smith_complaint", "Jennifer_Smith"],
    ["Referral_Mohammed_Al-Rashid_2026", "Mohammed_Al-Rashid"],
  ])("finds the name in %s", async (stem, name) => {
    const spans = await detector.detect(stem, []);
    expect(spans.map((s) => stem.slice(s.start, s.end))).toContain(name);
  });

  it("returns offsets into the caller's original text", async () => {
    const stem = "Jennifer_Smith_complaint";
    const [span] = await detector.detect(stem, []);
    expect(stem.slice(span.start, span.end)).toBe("Jennifer_Smith");
  });

  it("still honours the allow-list across underscores", async () => {
    const spans = await detector.detect("Jennifer_Smith_board_report", ["Jennifer Smith"]);
    expect(spans).toEqual([]);
  });
});

describe("CompromiseNameDetector with a second candidate source", () => {
  const text = "Student Oluwaseun Adeyemi met Superintendent Dana Whitfield at Lincoln Elementary.";
  const at = (s: string) => ({ start: text.indexOf(s), end: text.indexOf(s) + s.length });

  it("adds names compromise misses", async () => {
    const withRemote = new CompromiseNameDetector(async () => [at("Oluwaseun Adeyemi")]);
    const found = (await withRemote.detect(text, [])).map((s) => text.slice(s.start, s.end));
    expect(found).toContain("Oluwaseun Adeyemi");
  });

  it("runs extra candidates through the roster allow-list and institution filter", async () => {
    const withRemote = new CompromiseNameDetector(async () => [
      at("Superintendent Dana Whitfield"),
      at("Lincoln"),
    ]);
    const found = (await withRemote.detect(text, ["Dana Whitfield"])).map((s) =>
      text.slice(s.start, s.end)
    );
    expect(found.join(" ")).not.toMatch(/Whitfield|Lincoln/);
  });

  it("starts the second source before the roster read finishes", async () => {
    const order: string[] = [];
    let releaseRoster!: (names: string[]) => void;
    const roster = new Promise<string[]>((resolve) => {
      releaseRoster = resolve;
    });
    const withRemote = new CompromiseNameDetector(async () => {
      order.push("remote started");
      return [];
    });

    const pending = withRemote.detect(text, roster);
    await Promise.resolve();
    order.push("roster resolved");
    releaseRoster([]);
    await pending;

    expect(order).toEqual(["remote started", "roster resolved"]);
  });

  it("sees the underscore-swapped text, so its offsets index the original", async () => {
    const stem = "Oluwaseun_Adeyemi_referral";
    let seen = "";
    const withRemote = new CompromiseNameDetector(async (t) => {
      seen = t;
      return [{ start: 0, end: 17 }];
    });
    const spans = await withRemote.detect(stem, []);
    expect(seen).toBe("Oluwaseun Adeyemi referral");
    expect(spans.map((s) => stem.slice(s.start, s.end))).toContain("Oluwaseun_Adeyemi");
  });
});

describe("CompromiseNameDetector allow-list with a leading non-name word", () => {
  const roster = ["Faith Okonkwo", "Dana Whitfield"];
  // spaCy's spans, as the service returned them in the eval harness.
  const remoteSpan = (text: string, s: string) =>
    new CompromiseNameDetector(async () => [{ start: text.indexOf(s), end: text.indexOf(s) + s.length }]);
  const found = async (text: string, s: string) =>
    (await remoteSpan(text, s).detect(text, roster)).map((sp) => text.slice(sp.start, sp.end));

  it.each([
    ["Contact Okonkwo before releasing records.", "Contact Okonkwo"],
    ["Ask Whitfield about the timeline.", "Ask Whitfield"],
    ["Per Whitfield, the bus route changes.", "Per Whitfield"],
  ])("keeps the board member in %s", async (text, span) => {
    expect((await found(text, span)).join(" ")).not.toMatch(/Okonkwo|Whitfield/);
  });

  it("still redacts a student who shares a board member's surname", async () => {
    const text = "Hope Okonkwo was absent three days.";
    expect(await found(text, "Hope Okonkwo")).toContain("Hope Okonkwo");
  });

  it("still redacts a stranger after an imperative verb", async () => {
    const text = "Contact Nwachukwu before releasing records.";
    expect((await found(text, "Contact Nwachukwu")).join(" ")).toMatch(/Nwachukwu/);
  });
});

describe("deriveDeclinedNaming with the real name detector", () => {
  it("does not store a student's name from an underscore filename", async () => {
    const naming = await deriveDeclinedNaming({
      originalFileName: "Jennifer_Smith_complaint.pdf",
      redact: redactNames,
    });
    expect(naming.base).not.toMatch(/Jennifer|Smith/i);
    expect(naming.base).toMatch(/complaint/i);
  });
});
