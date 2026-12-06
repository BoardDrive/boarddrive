import { describe, expect, it } from "vitest";
import { PolicyIndexError, displayableIndexError } from "./index-error";

/**
 * `errorMessage` is rendered verbatim in Settings → Library, so what lands in
 * it is a display decision, not a logging one. The rule is allow-list: messages
 * we wrote for that panel pass through, anything else is replaced.
 */
describe("displayableIndexError", () => {
  it("passes through a message written for the admin", () => {
    const message = "The document produced no indexable text.";
    expect(displayableIndexError(new PolicyIndexError(message))).toBe(message);
  });

  it("replaces a provider error rather than showing its response body", () => {
    const err = new Error(
      'Voyage /embeddings failed (401): {"detail":"Invalid API key sk-live-abc123"}'
    );
    const shown = displayableIndexError(err);
    expect(shown).not.toContain("sk-live-abc123");
    expect(shown).not.toContain("Voyage");
    expect(shown).toContain("Reindex");
  });

  it("replaces a database error rather than naming columns", () => {
    const err = new Error('relation "policy_chunks" does not exist');
    expect(displayableIndexError(err)).not.toContain("policy_chunks");
  });

  it("handles a non-Error throw", () => {
    expect(displayableIndexError("boom")).toContain("Reindex");
    expect(displayableIndexError(undefined)).toContain("Reindex");
  });

  it("bounds a long admin-facing message to the column width", () => {
    const shown = displayableIndexError(new PolicyIndexError("x".repeat(5000)));
    expect(shown.length).toBe(1000);
  });
});
