/**
 * Which public release this copy of BoardDrive is.
 *
 * The private repository ships `RELEASE = null`: the hosted service is not a
 * release and never shows an update notice. The public export
 * (scripts/public-export/export.mjs) rewrites the `RELEASE` line below with the
 * version it is building and the public repository's name, and writes the same
 * pair to `release.json` at the repository root. A district's copy compares its
 * own version with the `release.json` on the public repository's main branch
 * (`src/lib/release-check.ts`) and, when it is behind, points the superuser at
 * the **Update BoardDrive** GitHub Action in their copy.
 *
 * Keep the `RELEASE` line exactly as it is: the export matches it literally and
 * fails when it cannot.
 */
export interface ReleaseInfo {
  /** `YYYY.MM.DD` or `YYYY.MM.DD.HHMM` (UTC). */
  version: string;
  /** The public repository, `owner/name`. */
  repo: string;
}

export const RELEASE: ReleaseInfo | null = { version: "2026.12.06.1653", repo: "BoardDrive/boarddrive" };

/** The workflow file the export ships in every district's copy. */
export const UPDATE_WORKFLOW_FILE = "update-boarddrive.yml";

const VERSION_RE = /^\d{4}\.\d{2}\.\d{2}(?:\.\d{1,4})?$/;
const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

export function isReleaseVersion(v: unknown): v is string {
  return typeof v === "string" && VERSION_RE.test(v);
}

export function isReleaseRepo(r: unknown): r is string {
  return typeof r === "string" && REPO_RE.test(r);
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer. */
export function compareReleaseVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * The link to the Update BoardDrive workflow in this deployment's own GitHub
 * repository, from Vercel's system variables. Null when the deployment does not
 * come from GitHub (or the variables are not exposed); the notice then says
 * where to find it instead.
 */
/**
 * GitHub's new-file page in this deployment's repository with the Update
 * BoardDrive workflow filled in: the Deploy button's copy has no
 * .github/workflows, so this is how a fresh install gets its updater. Null
 * when the repository is unknown (see updateWorkflowUrl).
 */
export function updaterSetupUrl(
  env: Record<string, string | undefined>,
  workflowText: string
): string | null {
  if (env.VERCEL_GIT_PROVIDER !== "github") return null;
  const owner = env.VERCEL_GIT_REPO_OWNER;
  const slug = env.VERCEL_GIT_REPO_SLUG;
  if (!owner || !slug || !isReleaseRepo(`${owner}/${slug}`)) return null;
  const branch = env.VERCEL_GIT_COMMIT_REF || "main";
  // %20 rather than URLSearchParams' "+": spaces must survive however GitHub
  // decodes the query.
  const filename = encodeURIComponent(`.github/workflows/${UPDATE_WORKFLOW_FILE}`);
  const value = encodeURIComponent(workflowText);
  return `https://github.com/${owner}/${slug}/new/${encodeURIComponent(branch)}?filename=${filename}&value=${value}`;
}

export function updateWorkflowUrl(env: Record<string, string | undefined>): string | null {
  if (env.VERCEL_GIT_PROVIDER !== "github") return null;
  const owner = env.VERCEL_GIT_REPO_OWNER;
  const slug = env.VERCEL_GIT_REPO_SLUG;
  if (!owner || !slug || !isReleaseRepo(`${owner}/${slug}`)) return null;
  return `https://github.com/${owner}/${slug}/actions/workflows/${UPDATE_WORKFLOW_FILE}`;
}
