import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";

/**
 * Every route the FREE one-release rule depends on calls its gate.
 *
 * The rule is enforced route by route (plan-limits.ts), so it can be forgotten
 * route by route — the same reason drive-connect-gate.test.ts exists.
 * Source-level on purpose: what needs guarding is that each call is PRESENT,
 * and a new route added without it is the failure this catches.
 */
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const M = "src/app/api/meetings/[id]";

/** Leaving DRAFT spends the release. */
const TRANSITION_ROUTES = [`${M}/publish/route.ts`, `${M}/move-to-review/route.ts`];

/** Exports a FREE district may only take of its released meeting. */
const EXPORT_ROUTES = [
  `${M}/agenda-pdf/route.ts`,
  `${M}/packet/route.ts`,
  `${M}/packet/options/route.ts`,
  `${M}/motion-pdf/route.ts`,
  `${M}/minutes-mode-docx/route.ts`,
  `${M}/minutes-finalized/pdf/route.ts`,
  `${M}/minutes-finalized/google-doc/route.ts`,
  `${M}/minutes-google-doc/route.ts`,
];

const TRIAL_KEYS = ["showGenerateNarrative", "aiMeetingFeedbackEnabled", "aiMinutesReviewEnabled"];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

describe("the FREE release gates", () => {
  it.each(TRANSITION_ROUTES)("%s claims the release before leaving DRAFT", (file) => {
    expect(read(file)).toContain("freeReleaseDenial(");
  });

  it("no other route writes a REVIEW or PUBLISHED status", () => {
    // A third way out of DRAFT would be a third place the release must hold.
    const writes = /\.set\(\{[^}]*\bstatus:\s*"(REVIEW|PUBLISHED)"/;
    const writers = sourceFiles(join(ROOT, "src"))
      .map((p) => p.slice(ROOT.length + 1))
      .filter((p) => !p.startsWith("src/lib/db/seed") && !p.startsWith("src/lib/demo/"))
      .filter((p) => writes.test(read(p)));
    expect(writers.sort()).toEqual([...TRANSITION_ROUTES].sort());
  });

  it("creates meetings outside DRAFT only where the plan is checked", () => {
    // An insert is a way out of DRAFT too: a meeting CREATED in REVIEW never
    // passes the transition gate, and every later gate keys on DRAFT. Every
    // runtime insert into meetings must either write the literal "DRAFT" or
    // go through freeCreateStatusDenial. Seeds are provisioning, not requests.
    const inserts = sourceFiles(join(ROOT, "src"))
      .map((p) => p.slice(ROOT.length + 1))
      .filter((p) => !p.startsWith("src/lib/db/seed") && !p.startsWith("src/lib/demo/"))
      .filter((p) => /\.insert\(meetings\)/.test(read(p)));
    expect(inserts.length).toBeGreaterThan(0);
    for (const file of inserts) {
      const source = read(file);
      const draftOnly = /status:\s*"DRAFT"/.test(source);
      expect(draftOnly || source.includes("freeCreateStatusDenial("), file).toBe(true);
    }
  });

  it.each(EXPORT_ROUTES)("%s refuses an unreleased FREE draft", (file) => {
    expect(read(file)).toContain("freeExportDenial(");
  });

  it("names the meeting at every gate on a trial tool", () => {
    // Without the meeting, FREE simply stays locked — safe, but it breaks the
    // trial. Every route gating a trial key must pass `{ meetingId }`.
    const gate = new RegExp(
      `(requireFeature|featureEnabled)\\("(${TRIAL_KEYS.join("|")})"(\\)|, \\{ meetingId)`,
      "g"
    );
    const missing: string[] = [];
    for (const path of sourceFiles(join(ROOT, "src/app"))) {
      for (const match of read(path.slice(ROOT.length + 1)).matchAll(gate)) {
        if (match[3] === ")") missing.push(`${path.slice(ROOT.length + 1)}: ${match[2]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
