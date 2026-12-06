import { getPlatformSetting } from "@/lib/settings";

/**
 * Read-only access to the product's own repository, for the platform review
 * tool. Four reads (a file, a directory, code search, a path's history) and no
 * writes: the token is a fine-grained one with Contents: read on this one
 * repository (platform settings `reviewGithubToken` / `reviewGithubRepo`), so
 * nothing here could write even if it tried.
 *
 * Reads default to the commit this deployment was built from
 * (VERCEL_GIT_COMMIT_SHA), so the model reads the code that is running rather
 * than whatever `main` holds now. A district's own deployment may be behind.
 * Code search is the exception: GitHub only indexes the default branch.
 *
 * Nothing that looks like a credential is served (`isReadablePath`): env files,
 * keys, certificates. The repository should hold none, and this is the second
 * line if one ever lands there.
 */

const API = "https://api.github.com";
const TIMEOUT_MS = 15_000;

/** Largest file returned whole; longer files are cut and flagged. */
export const MAX_FILE_CHARS = 100_000;
const MAX_DIR_ENTRIES = 500;
const MAX_SEARCH_RESULTS = 20;
const MAX_HISTORY = 20;

export class ReviewGithubNotConfiguredError extends Error {
  constructor() {
    super(
      "GitHub access is not configured. Set reviewGithubToken (a fine-grained token " +
        "with Contents: read on the repository) and reviewGithubRepo (owner/name) " +
        "in platform settings."
    );
    this.name = "ReviewGithubNotConfiguredError";
  }
}

const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const REF_RE = /^[A-Za-z0-9._\/-]{1,200}$/;

/** owner/name, or null when it is not one. */
export function parseRepo(value: string | null | undefined): string | null {
  const v = value?.trim();
  return v && REPO_RE.test(v) ? v : null;
}

/** A branch, tag or commit the model may name; null when it is not one. */
export function checkRef(ref: unknown): string | null {
  if (typeof ref !== "string") return null;
  const r = ref.trim();
  if (!REF_RE.test(r) || r.includes("..")) return null;
  return r;
}

/**
 * A repository-relative path: no leading slash, no `..` or `.` segments, no
 * backslashes. "" is the repository root.
 */
export function checkPath(path: unknown): string | null {
  if (typeof path !== "string") return null;
  const p = path.trim().replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (p === "") return "";
  if (p.length > 500 || p.startsWith("/") || p.includes("\\")) return null;
  const segs = p.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return null;
  return p;
}

const CREDENTIAL_NAME_RES = [
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)\.npmrc$/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/i,
  /(^|\/)(service-account|credentials)[^/]*\.json$/i,
];

/** False for files that look like credentials, whatever they hold. */
export function isReadablePath(path: string): boolean {
  return !CREDENTIAL_NAME_RES.some((re) => re.test(path));
}

export interface GithubReviewConfig {
  token: string;
  repo: string;
  /** Default ref for reads: the deployed commit, else the default branch. */
  ref: string | null;
}

export async function githubReviewConfig(): Promise<GithubReviewConfig> {
  const [token, repoSetting] = await Promise.all([
    getPlatformSetting("reviewGithubToken"),
    getPlatformSetting("reviewGithubRepo"),
  ]);
  const repo = parseRepo(repoSetting);
  if (!token || !repo) throw new ReviewGithubNotConfiguredError();
  return { token, repo, ref: checkRef(process.env.VERCEL_GIT_COMMIT_SHA) };
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function gh<T>(
  cfg: GithubReviewConfig,
  path: string,
  fetchImpl: FetchLike,
  accept = "application/vnd.github+json"
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const res = await fetchImpl(`${API}${path}`, {
    headers: {
      Accept: accept,
      Authorization: `Bearer ${cfg.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "boarddrive-review",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    return { ok: false, status: res.status, error: body?.message ?? `GitHub answered ${res.status}` };
  }
  return { ok: true, data: (await res.json()) as T };
}

const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const refQuery = (ref: string | null) => (ref ? `?ref=${encodeURIComponent(ref)}` : "");

export type ToolAnswer = Record<string, unknown>;

export async function readRepoFile(
  cfg: GithubReviewConfig,
  args: { path: unknown; ref?: unknown },
  fetchImpl: FetchLike = fetch
): Promise<ToolAnswer> {
  const path = checkPath(args.path);
  if (!path) return { error: "path must be a repository-relative file path" };
  if (!isReadablePath(path)) return { error: "That file looks like a credential and is not served." };
  const ref = args.ref === undefined ? cfg.ref : checkRef(args.ref);
  if (args.ref !== undefined && !ref) return { error: "ref is not a valid branch, tag or commit" };

  const r = await gh<{ type: string; encoding?: string; content?: string; size: number; sha: string }>(
    cfg,
    `/repos/${cfg.repo}/contents/${enc(path)}${refQuery(ref)}`,
    fetchImpl
  );
  if (!r.ok) return { error: r.error, status: r.status };
  if (Array.isArray(r.data) || r.data.type !== "file") {
    return { error: `${path} is not a file; use list_directory` };
  }
  if (r.data.encoding !== "base64" || typeof r.data.content !== "string") {
    return { error: `${path} is too large to read through the API (${r.data.size} bytes)` };
  }
  const text = Buffer.from(r.data.content, "base64").toString("utf8");
  if (text.includes("\u0000")) return { error: `${path} is a binary file` };
  const truncated = text.length > MAX_FILE_CHARS;
  return {
    path,
    ref: ref ?? "default branch",
    size: r.data.size,
    truncated,
    content: truncated ? text.slice(0, MAX_FILE_CHARS) : text,
  };
}

export async function listRepoDirectory(
  cfg: GithubReviewConfig,
  args: { path?: unknown; ref?: unknown },
  fetchImpl: FetchLike = fetch
): Promise<ToolAnswer> {
  const path = checkPath(args.path ?? "");
  if (path === null) return { error: "path must be a repository-relative directory path" };
  const ref = args.ref === undefined ? cfg.ref : checkRef(args.ref);
  if (args.ref !== undefined && !ref) return { error: "ref is not a valid branch, tag or commit" };

  const r = await gh<{ name: string; path: string; type: string; size: number }[]>(
    cfg,
    `/repos/${cfg.repo}/contents/${enc(path)}${refQuery(ref)}`,
    fetchImpl
  );
  if (!r.ok) return { error: r.error, status: r.status };
  if (!Array.isArray(r.data)) return { error: `${path} is a file; use read_file` };
  return {
    path: path || "/",
    ref: ref ?? "default branch",
    truncated: r.data.length > MAX_DIR_ENTRIES,
    entries: r.data.slice(0, MAX_DIR_ENTRIES).map((e) => ({
      name: e.name,
      type: e.type === "dir" ? "dir" : "file",
      ...(e.type === "dir" ? {} : { size: e.size }),
    })),
  };
}

export async function searchRepoCode(
  cfg: GithubReviewConfig,
  args: { query: unknown },
  fetchImpl: FetchLike = fetch
): Promise<ToolAnswer> {
  if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 200) {
    return { error: "query must be 1-200 characters" };
  }
  // The repository qualifier is ours, appended last; one in the model's query
  // could only narrow further, and GitHub ANDs qualifiers.
  const q = `${args.query.trim()} repo:${cfg.repo}`;
  const r = await gh<{
    total_count: number;
    items: { path: string; text_matches?: { fragment: string }[] }[];
  }>(
    cfg,
    `/search/code?q=${encodeURIComponent(q)}&per_page=${MAX_SEARCH_RESULTS}`,
    fetchImpl,
    "application/vnd.github.text-match+json"
  );
  if (!r.ok) return { error: r.error, status: r.status };
  return {
    note: "Code search covers the default branch only.",
    totalCount: r.data.total_count,
    results: r.data.items
      .filter((i) => isReadablePath(i.path))
      .map((i) => ({
        path: i.path,
        fragments: (i.text_matches ?? []).slice(0, 3).map((m) => m.fragment),
      })),
  };
}

export async function repoFileHistory(
  cfg: GithubReviewConfig,
  args: { path: unknown; ref?: unknown },
  fetchImpl: FetchLike = fetch
): Promise<ToolAnswer> {
  const path = checkPath(args.path);
  if (!path) return { error: "path must be a repository-relative path" };
  const ref = args.ref === undefined ? cfg.ref : checkRef(args.ref);
  if (args.ref !== undefined && !ref) return { error: "ref is not a valid branch, tag or commit" };
  const sha = ref ? `&sha=${encodeURIComponent(ref)}` : "";

  const r = await gh<{ sha: string; commit: { message: string; author: { date: string } | null } }[]>(
    cfg,
    `/repos/${cfg.repo}/commits?path=${encodeURIComponent(path)}&per_page=${MAX_HISTORY}${sha}`,
    fetchImpl
  );
  if (!r.ok) return { error: r.error, status: r.status };
  return {
    path,
    // Subject line and date only: no author names or addresses.
    commits: r.data.map((c) => ({
      sha: c.sha.slice(0, 12),
      date: c.commit.author?.date ?? null,
      subject: c.commit.message.split("\n")[0].slice(0, 200),
    })),
  };
}
