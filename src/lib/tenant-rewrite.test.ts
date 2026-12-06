import { describe, it, expect } from "vitest";
import { tenantRewriteUrl } from "./tenant-rewrite";

describe("tenantRewriteUrl", () => {
  it("keeps the query string through the slug rewrite", () => {
    const url = tenantRewriteUrl(
      "/auth/link",
      "https://app.example.com/lakeview/auth/link?token=abc&email=a%40b.org"
    );
    expect(url.pathname).toBe("/auth/link");
    expect(url.searchParams.get("token")).toBe("abc");
    expect(url.searchParams.get("email")).toBe("a@b.org");
  });

  it("keeps the login page's error and return address", () => {
    const url = tenantRewriteUrl(
      "/login",
      "https://app.example.com/lakeview/login?error=Verification&callbackUrl=%2Flakeview%2Fmeetings%2F1"
    );
    expect(url.toString()).toBe(
      "https://app.example.com/login?error=Verification&callbackUrl=%2Flakeview%2Fmeetings%2F1"
    );
  });

  it("adds nothing when there is no query", () => {
    expect(tenantRewriteUrl("/archive", "https://app.example.com/lakeview").toString()).toBe(
      "https://app.example.com/archive"
    );
  });
});
