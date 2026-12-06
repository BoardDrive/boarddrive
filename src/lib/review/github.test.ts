import { describe, expect, it, vi } from "vitest";
import {
  checkPath,
  checkRef,
  isReadablePath,
  listRepoDirectory,
  MAX_FILE_CHARS,
  parseRepo,
  readRepoFile,
  repoFileHistory,
  searchRepoCode,
  type FetchLike,
  type GithubReviewConfig,
} from "./github";

const CFG: GithubReviewConfig = { token: "tok", repo: "acme/app", ref: "abc123" };

function fakeFetch(body: unknown, status = 200) {
  return vi.fn<FetchLike>(async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  );
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("input checks", () => {
  it("accepts owner/name repos only", () => {
    expect(parseRepo("acme/app")).toBe("acme/app");
    expect(parseRepo(" acme/app.js ")).toBe("acme/app.js");
    expect(parseRepo("acme")).toBeNull();
    expect(parseRepo("acme/app/extra")).toBeNull();
    expect(parseRepo("https://github.com/acme/app")).toBeNull();
  });

  it("accepts plain refs and refuses traversal", () => {
    expect(checkRef("main")).toBe("main");
    expect(checkRef("feature/x-1")).toBe("feature/x-1");
    expect(checkRef("a..b")).toBeNull();
    expect(checkRef("main?x=1")).toBeNull();
    expect(checkRef(42)).toBeNull();
  });

  it("accepts repository-relative paths only", () => {
    expect(checkPath("src/lib/db/schema.ts")).toBe("src/lib/db/schema.ts");
    expect(checkPath("./src/")).toBe("src");
    expect(checkPath("")).toBe("");
    expect(checkPath("/etc/passwd")).toBeNull();
    expect(checkPath("src/../../x")).toBeNull();
    expect(checkPath("src//x")).toBeNull();
    expect(checkPath("src\\x")).toBeNull();
    expect(checkPath(null)).toBeNull();
  });

  it("withholds files that look like credentials", () => {
    for (const p of [".env", ".env.local", "apps/web/.env.production", "key.pem", "certs/a.p12",
      ".npmrc", "id_rsa", "deploy/service-account-prod.json", "credentials.json"]) {
      expect(isReadablePath(p), p).toBe(false);
    }
    for (const p of ["src/lib/env.ts", "docs/environment.md", "src/lib/db/schema.ts", ".env-example.md"]) {
      expect(isReadablePath(p), p).toBe(true);
    }
  });
});

describe("readRepoFile", () => {
  it("reads at the deployed ref with the token", async () => {
    const f = fakeFetch({ type: "file", encoding: "base64", content: b64("hello"), size: 5, sha: "s" });
    const r = await readRepoFile(CFG, { path: "src/a b.ts" }, f);
    expect(r).toMatchObject({ path: "src/a b.ts", ref: "abc123", content: "hello", truncated: false });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/acme/app/contents/src/a%20b.ts?ref=abc123");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("refuses a credential file without asking GitHub", async () => {
    const f = fakeFetch({});
    expect(await readRepoFile(CFG, { path: ".env.local" }, f)).toHaveProperty("error");
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses a bad path or ref without asking GitHub", async () => {
    const f = fakeFetch({});
    expect(await readRepoFile(CFG, { path: "../x" }, f)).toHaveProperty("error");
    expect(await readRepoFile(CFG, { path: "a.ts", ref: "a..b" }, f)).toHaveProperty("error");
    expect(f).not.toHaveBeenCalled();
  });

  it("cuts long files and flags it", async () => {
    const long = "x".repeat(MAX_FILE_CHARS + 10);
    const f = fakeFetch({ type: "file", encoding: "base64", content: b64(long), size: long.length, sha: "s" });
    const r = await readRepoFile(CFG, { path: "big.txt" }, f);
    expect(r.truncated).toBe(true);
    expect((r.content as string).length).toBe(MAX_FILE_CHARS);
  });

  it("refuses binaries and directories", async () => {
    const bin = fakeFetch({ type: "file", encoding: "base64", content: b64("a\u0000b"), size: 3, sha: "s" });
    expect(await readRepoFile(CFG, { path: "a.png" }, bin)).toHaveProperty("error");
    const dir = fakeFetch([{ name: "x", path: "src/x", type: "file", size: 1 }]);
    expect(await readRepoFile(CFG, { path: "src" }, dir)).toHaveProperty("error");
  });

  it("passes GitHub's error message through", async () => {
    const r = await readRepoFile(CFG, { path: "nope.ts" }, fakeFetch({ message: "Not Found" }, 404));
    expect(r).toEqual({ error: "Not Found", status: 404 });
  });

  it("uses the default branch when the deployment has no commit sha", async () => {
    const f = fakeFetch({ type: "file", encoding: "base64", content: b64("x"), size: 1, sha: "s" });
    await readRepoFile({ ...CFG, ref: null }, { path: "a.ts" }, f);
    expect(f.mock.calls[0][0]).toBe("https://api.github.com/repos/acme/app/contents/a.ts");
  });
});

describe("listRepoDirectory", () => {
  it("lists entries without file contents", async () => {
    const f = fakeFetch([
      { name: "lib", path: "src/lib", type: "dir", size: 0 },
      { name: "a.ts", path: "src/a.ts", type: "file", size: 12 },
    ]);
    const r = await listRepoDirectory(CFG, { path: "src" }, f);
    expect(r.entries).toEqual([
      { name: "lib", type: "dir" },
      { name: "a.ts", type: "file", size: 12 },
    ]);
  });
});

describe("searchRepoCode", () => {
  it("scopes the query to the configured repository and drops credential paths", async () => {
    const f = fakeFetch({
      total_count: 2,
      items: [
        { path: "src/a.ts", text_matches: [{ fragment: "foo()" }] },
        { path: ".env", text_matches: [{ fragment: "SECRET=" }] },
      ],
    });
    const r = await searchRepoCode(CFG, { query: "foo" }, f);
    expect(decodeURIComponent(f.mock.calls[0][0])).toContain("q=foo repo:acme/app");
    expect(r.results).toEqual([{ path: "src/a.ts", fragments: ["foo()"] }]);
  });

  it("refuses an empty or oversized query", async () => {
    const f = fakeFetch({});
    expect(await searchRepoCode(CFG, { query: " " }, f)).toHaveProperty("error");
    expect(await searchRepoCode(CFG, { query: "x".repeat(201) }, f)).toHaveProperty("error");
    expect(f).not.toHaveBeenCalled();
  });
});

describe("repoFileHistory", () => {
  it("returns subject lines and dates, never authors", async () => {
    const f = fakeFetch([
      {
        sha: "0123456789abcdef",
        commit: {
          message: "Fix it\n\nCo-Authored-By: Someone <a@b.c>",
          author: { name: "Person", email: "p@x.org", date: "2026-11-01T00:00:00Z" },
        },
      },
    ]);
    const r = await repoFileHistory(CFG, { path: "src/a.ts" }, f);
    expect(r.commits).toEqual([{ sha: "0123456789ab", date: "2026-11-01T00:00:00Z", subject: "Fix it" }]);
    expect(JSON.stringify(r)).not.toContain("p@x.org");
  });
});
