import {
  RELEASE,
  compareReleaseVersions,
  isReleaseVersion,
  updateWorkflowUrl,
  updaterSetupUrl,
  type ReleaseInfo,
} from "@/lib/release";
import { updaterWorkflow } from "@/lib/updater-workflow";

/**
 * Is a newer public release out than the one this copy runs?
 *
 * Reads `release.json` from the public repository's main branch on GitHub —
 * a public file; nothing about the district is sent. Cached per instance for
 * six hours (an hour after a failure), with a short timeout, so a slow GitHub
 * never holds up the page asking.
 */

export type ReleaseStatus =
  | { selfHosted: false }
  | {
      selfHosted: true;
      current: string;
      /** Null when GitHub could not be read. */
      latest: string | null;
      updateAvailable: boolean;
      /** The Update BoardDrive workflow in this deployment's own repository. */
      updateUrl: string | null;
      /** GitHub's new-file page with the updater filled in (fresh installs lack it). */
      setupUrl: string | null;
    };

const OK_TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_TTL_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 3000;

let cache: { repo: string; at: number; ttl: number; latest: string | null } | null = null;

export function clearReleaseCheckCache() {
  cache = null;
}

export function latestReleaseUrl(repo: string): string {
  return `https://raw.githubusercontent.com/${repo}/main/release.json`;
}

async function fetchLatest(repo: string, fetchImpl: typeof fetch): Promise<string | null> {
  try {
    const res = await fetchImpl(latestReleaseUrl(repo), {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { version?: unknown };
    return isReleaseVersion(body.version) ? body.version : null;
  } catch {
    return null;
  }
}

export async function releaseStatus(opts: {
  release?: ReleaseInfo | null;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: number;
} = {}): Promise<ReleaseStatus> {
  const release = opts.release === undefined ? RELEASE : opts.release;
  if (!release) return { selfHosted: false };
  const now = opts.now ?? Date.now();

  let latest: string | null;
  if (cache && cache.repo === release.repo && now - cache.at < cache.ttl) {
    latest = cache.latest;
  } else {
    latest = await fetchLatest(release.repo, opts.fetchImpl ?? fetch);
    cache = { repo: release.repo, at: now, ttl: latest ? OK_TTL_MS : FAIL_TTL_MS, latest };
  }

  return {
    selfHosted: true,
    current: release.version,
    latest,
    updateAvailable: latest !== null && compareReleaseVersions(latest, release.version) > 0,
    updateUrl: updateWorkflowUrl(opts.env ?? process.env),
    setupUrl: updaterSetupUrl(opts.env ?? process.env, updaterWorkflow(release.repo)),
  };
}
