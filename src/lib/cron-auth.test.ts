import { describe, expect, it } from "vitest";
import { cronAuthorized } from "./cron-auth";

const req = (auth?: string) =>
  new Request("https://example.test/api/cron/x", auth === undefined ? {} : { headers: { authorization: auth } });

describe("cronAuthorized", () => {
  it("accepts the configured secret as a bearer token", () => {
    expect(cronAuthorized(req("Bearer s3cret"), "s3cret")).toBe(true);
  });

  it("refuses a wrong, partial, longer or differently-cased token", () => {
    for (const h of ["Bearer s3cre", "Bearer s3cretX", "Bearer S3CRET", "Bearer  s3cret", "Bearer x"]) {
      expect(cronAuthorized(req(h), "s3cret")).toBe(false);
    }
  });

  it("refuses a missing header, another scheme or an empty token", () => {
    expect(cronAuthorized(req(), "s3cret")).toBe(false);
    expect(cronAuthorized(req("s3cret"), "s3cret")).toBe(false);
    expect(cronAuthorized(req("Basic s3cret"), "s3cret")).toBe(false);
    expect(cronAuthorized(req("Bearer "), "s3cret")).toBe(false);
  });

  it("refuses everything when no secret is configured", () => {
    expect(cronAuthorized(req("Bearer "), "")).toBe(false);
    expect(cronAuthorized(req("Bearer undefined"), undefined)).toBe(false);
  });

  it("does not throw on multi-byte input", () => {
    expect(cronAuthorized(req("Bearer s3crét"), "s3cret")).toBe(false);
  });
});
