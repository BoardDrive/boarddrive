import { describe, expect, it } from "vitest";
import type { ErrorEvent } from "@sentry/nextjs";
import { isNodeProcessWarning, scrubBreadcrumb, scrubEvent, scrubText, stripQuery } from "./scrub";

describe("scrubText", () => {
  it("withholds a Drizzle query's params but keeps the SQL", () => {
    const msg = 'Failed query: insert into "users" ("email") values ($1)\nparams: pat.lee@example.org';
    const out = scrubText(msg);
    expect(out).toContain('insert into "users"');
    expect(out).toContain("params: [withheld]");
    expect(out).not.toContain("pat.lee");
  });

  it("withholds the value quoted in a Postgres key detail", () => {
    expect(scrubText("Key (email)=(pat.lee@example.org) already exists.")).toBe(
      "Key (email)=([withheld]) already exists."
    );
  });

  it("masks email addresses and phone numbers", () => {
    const out = scrubText("send to pat.lee@example.org failed; callback (555) 123-4567 or +1 555.987.6543");
    expect(out).not.toMatch(/pat\.lee|123-4567|987\.6543/);
    expect(out).toContain("[email]");
    expect(out).toContain("[number]");
  });

  it("leaves ids, dates and stack positions alone", () => {
    const msg = "meeting 67c25e4f-e41c-4ad0-9a36-ba50a84cf5b9 on 2026-10-30 at chunk.js:404:5174";
    expect(scrubText(msg)).toBe(msg);
  });
});

describe("stripQuery", () => {
  it("drops the query string and fragment", () => {
    expect(stripQuery("https://x.test/lhs/api/policies/ask?q=student+name#a")).toBe(
      "https://x.test/lhs/api/policies/ask"
    );
    expect(stripQuery("/api/meetings/1")).toBe("/api/meetings/1");
  });
});

describe("scrubEvent", () => {
  it("keeps method and path, tags the district, and drops everything else from the request", () => {
    const event = {
      request: {
        method: "POST",
        url: "https://app.test/lhs/api/meetings/1?token=abc",
        data: '{"title":"Discipline hearing for a student"}',
        cookies: { session: "secret" },
        query_string: "token=abc",
        headers: { "X-Tenant-Slug": "lhs", cookie: "session=secret" },
      },
      user: { id: "u1", email: "pat.lee@example.org", ip_address: "10.0.0.1" },
      server_name: "host-1",
    } as unknown as ErrorEvent;

    const out = scrubEvent(event);
    expect(out.request).toEqual({ method: "POST", url: "https://app.test/lhs/api/meetings/1" });
    expect(out.tags).toEqual({ district: "lhs" });
    expect(out.user).toBeUndefined();
    expect(out.server_name).toBeUndefined();
    expect(JSON.stringify(out)).not.toMatch(/secret|Discipline|pat\.lee|10\.0\.0\.1/);
  });

  it("ignores a district header that is not slug-shaped", () => {
    const event = {
      request: { headers: { "x-tenant-slug": "<script>" } },
    } as unknown as ErrorEvent;
    expect(scrubEvent(event).tags).toBeUndefined();
  });

  it("scrubs exception values, messages, and drops raw console arguments", () => {
    const event = {
      message: "failed for pat.lee@example.org",
      logentry: { message: "failed for pat.lee@example.org", params: ["x"] },
      exception: { values: [{ type: "DrizzleQueryError", value: "Failed query: select 1\nparams: 42,pat" }] },
      extra: { arguments: ["[/api/x] failed:", { email: "pat.lee@example.org" }], other: 1 },
    } as unknown as ErrorEvent;

    const out = scrubEvent(event);
    expect(out.message).toBe("failed for [email]");
    expect(out.logentry).toEqual({ message: "failed for [email]" });
    expect(out.exception?.values?.[0].value).toBe("Failed query: select 1\nparams: [withheld]");
    expect(out.extra).toEqual({ other: 1 });
  });
});

describe("scrubBreadcrumb", () => {
  it("drops UI breadcrumbs, whose selectors can quote agenda text", () => {
    expect(scrubBreadcrumb({ category: "ui.click", message: 'button[title="Expel student"]' })).toBeNull();
  });

  it("strips query strings from fetch and navigation URLs and drops console arguments", () => {
    const fetchCrumb = scrubBreadcrumb({
      category: "fetch",
      data: { url: "/lhs/api/search?q=jane", method: "GET", status_code: 500 },
    });
    expect(fetchCrumb?.data).toEqual({ url: "/lhs/api/search", method: "GET", status_code: 500 });

    const nav = scrubBreadcrumb({ category: "navigation", data: { from: "/a?x=1", to: "/b?y=2" } });
    expect(nav?.data).toEqual({ from: "/a", to: "/b" });

    const consoleCrumb = scrubBreadcrumb({
      category: "console",
      message: "send to pat.lee@example.org failed",
      data: { arguments: ["send to", "pat.lee@example.org"], logger: "console" },
    });
    expect(consoleCrumb?.message).toBe("send to [email] failed");
    expect(consoleCrumb?.data).toEqual({ logger: "console" });
  });
});

describe("isNodeProcessWarning", () => {
  const ev = (value: string) => ({ exception: { values: [{ value }] } }) as unknown as ErrorEvent;

  it("matches Node's own process warnings", () => {
    expect(
      isNodeProcessWarning(ev("(node:7) ExperimentalWarning: vm.USE_MAIN_CONTEXT_DEFAULT_LOADER is an experimental feature"))
    ).toBe(true);
    expect(isNodeProcessWarning(ev("(node:12) [DEP0040] DeprecationWarning: The `punycode` module is deprecated."))).toBe(true);
    expect(isNodeProcessWarning({ message: "(node:3) Warning: something" } as unknown as ErrorEvent)).toBe(true);
  });

  it("does not match application errors", () => {
    expect(isNodeProcessWarning(ev("[/api/meetings/[id]/edit-data] meeting lookup failed"))).toBe(false);
    expect(isNodeProcessWarning(ev("Warning: Cannot polyfill `Path2D`, rendering may be broken."))).toBe(false);
    expect(isNodeProcessWarning({} as ErrorEvent)).toBe(false);
  });
});
