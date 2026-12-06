import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldRunPolicyIndexInline } from "./start-policy-index";

// NODE_ENV is typed readonly, so assigning to it fails `tsc --noEmit` even
// though it works at runtime. vi.stubEnv is the supported way to set it, and it
// restores cleanly via unstubAllEnvs.
describe("shouldRunPolicyIndexInline", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is true in local development", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL", undefined);
    expect(shouldRunPolicyIndexInline()).toBe(true);
  });

  it("is false on Vercel even in development NODE_ENV", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL", "1");
    expect(shouldRunPolicyIndexInline()).toBe(false);
  });

  it("is false in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", undefined);
    expect(shouldRunPolicyIndexInline()).toBe(false);
  });
});
