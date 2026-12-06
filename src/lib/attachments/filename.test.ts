import { describe, it, expect } from "vitest";
import { deriveDeclinedNaming, slugifyForFileName } from "./filename";

/**
 * `deriveDeclinedNaming` is the single naming chokepoint for every path that
 * does NOT get a filename from a model: the non-AI ingest (`ingest-basic.ts`),
 * the declined-consent branch, and the granted-but-no-analysis fallback in
 * `ingest.ts`. Every district on every plan reaches it, so the property under
 * test is the one that matters — the uploader's raw filename never survives.
 */

/** Stands in for `redactPii` — the real one is in-process but needs settings + a tenant DB. */
const fakeRedact = async (text: string) =>
  text.replace(/Ellery Marcus|Ellery_Marcus/g, "[PERSON_1]");

describe("deriveDeclinedNaming", () => {
  it("strips a student name out of the uploaded filename", async () => {
    const naming = await deriveDeclinedNaming({
      originalFileName: "Ellery_Marcus_IEP_referral.pdf",
      redact: fakeRedact,
    });

    expect(naming.base).not.toMatch(/Ellery/i);
    expect(naming.base).not.toMatch(/Marcus/i);
    // The useful part survives — scrubbing shouldn't cost the whole name.
    expect(naming.base).toMatch(/IEP/i);
  });

  it("sends nothing to a model when there is no typed sentence", async () => {
    let refineCalls = 0;
    await deriveDeclinedNaming({
      originalFileName: "Ellery_Marcus_IEP_referral.pdf",
      redact: fakeRedact,
      refine: async () => {
        refineCalls++;
        return { fileName: "Nope", description: "Nope" };
      },
    });

    // The document and its filename are never model input on this path; only a
    // human-typed sentence can be, and there wasn't one.
    expect(refineCalls).toBe(0);
  });

  it("redacts the typed sentence before it reaches the model", async () => {
    const seen: string[] = [];
    await deriveDeclinedNaming({
      typed: "Referral packet for Ellery Marcus",
      originalFileName: "scan001.pdf",
      redact: fakeRedact,
      refine: async (safe) => {
        seen.push(safe);
        return { fileName: "Referral Packet", description: "A referral packet." };
      },
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toMatch(/Ellery|Marcus/i);
  });

  it("never returns an empty name", async () => {
    const naming = await deriveDeclinedNaming({
      originalFileName: "???.pdf",
      redact: async (t) => t,
    });
    expect(naming.base).toBe("Attachment");
  });

  it("writes no description when nothing was typed", async () => {
    // A filename is a label, not a description — inventing one here would
    // misrepresent it as something a human wrote.
    const naming = await deriveDeclinedNaming({
      originalFileName: "Budget.pdf",
      redact: async (t) => t,
    });
    expect(naming.description).toBeNull();
    expect(naming.refined).toBe(false);
  });
});

describe("slugifyForFileName", () => {
  it("drops redaction placeholders and the words that introduced them", () => {
    // "Referral packet for [PERSON_1]" must not become "Referral Packet For".
    expect(slugifyForFileName("Referral packet for [PERSON_1]")).toBe("Referral Packet");
  });

  it("returns empty when nothing survives, so callers can fall back", () => {
    expect(slugifyForFileName("[PERSON_1]")).toBe("");
  });
});
