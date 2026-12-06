"use client";

import { useEffect, useState } from "react";
import { useRole } from "@/lib/role-context";
import { releasedMeetingPhrase, type ReleasedMeetingRef } from "@/lib/released-meeting";

/**
 * Shared reader for /api/config/public.
 *
 * That endpoint was 38% of all production traffic — 207 requests out of 538 in
 * one 3.4-hour window, nearly triple the next-busiest route and more than every
 * page render combined. Not because it is slow, but because thirteen call sites
 * each ran their own bare fetch() against a `Cache-Control: no-store` route, and
 * two of them multiplied: ArchiveMeetingTile fetches per tile inside a .map(),
 * so a twenty-meeting archive page fired twenty identical requests for one
 * payload. Each is a cold function invocation that re-reads platform settings,
 * tenant settings, plan, tools config and the whole feature registry.
 *
 * Two rules fix nearly all of it:
 *
 *   1. Anonymous visitors don't ask. The route is behind requireAuth(), so a
 *      logged-out caller gets a 401 every time — 87 of them in that window,
 *      all from the public archive and agenda pages, all silently swallowed by
 *      `r.ok ? r.json() : null`. Returning null without the round trip is
 *      exactly what those callers already did with the 401.
 *   2. Concurrent callers share one request. An in-flight promise is reused and
 *      the result held briefly, so N components mounting together cost one
 *      invocation rather than N.
 *
 * Deliberately NOT used by the call sites that want deliberately fresh data —
 * the item editor and meeting builder re-read this after a settings change and
 * pass `cache: "no-store"` to say so. Those keep their direct fetch; a cache is
 * the wrong tool for a read whose point is to observe a just-made write.
 */

export interface PublicConfig {
  googleDriveConfigured?: boolean;
  tenantId?: string | null;
  fileWritesTo?: "hosted" | "drive";
  hostedStorageConfigured?: boolean;
  aiItemSummaryEnabled?: boolean;
  aiPodcastEnabled?: boolean;
  /** This user may request phone briefings — district switch + Settings allowlist. */
  aiPhoneBriefingEnabled?: boolean;
  /** This user may use "Ask this document" — district switch + Settings allowlist. */
  aiDocumentChatEnabled?: boolean;
  // Declared rather than left to the index signature: the upload components and
  // the Drive picker read these on mount, and `unknown` is what pushed them
  // into their own bare fetch() instead of this shared reader.
  googlePickerApiKey?: string | null;
  googleAppId?: string | null;
  aiEnabled?: boolean;
  attachmentConsentMode?: "ask" | "always" | "never";
  /** District recordings page (YouTube/Vimeo/Drive) from Minutes Tools settings. */
  videoRecordingLink?: string | null;
  features?: Record<string, { enabled?: boolean; locked?: boolean; granted?: boolean }>;
  /**
   * How much of the archive anonymous visitors see, after the plan cap — see
   * src/lib/public-archive.ts. Read by editor notices only; every public
   * route decides for itself on the server.
   */
  publicArchiveMode?: "hidden" | "pdf" | "full";
  /**
   * FREE only: the meeting holding the district's one release, or null while
   * unused. Drives `useProEnabledFor`, so the trial's Pro tools draw unlocked
   * on that meeting. Every route re-checks on the server.
   */
  freeReleasedMeetingId?: string | null;
  /** FREE only: the released meeting's title, date and editor link, for notices that name it. Null while unused or if it was deleted. */
  freeReleasedMeeting?: ReleasedMeetingRef | null;
  /**
   * FREE only: the archive mode the released meeting gets — the district's
   * choice capped by plan, without FREE's per-meeting cut. `publicArchiveMode`
   * above is the archive-wide answer, which on FREE is never "full".
   */
  releasedMeetingArchiveMode?: "hidden" | "pdf" | "full";
  /** This user may connect an external AI assistant (src/lib/mcp). */
  mcpConnectorEnabled?: boolean;
  /** This user may ask for a feature-request call (src/ee/voice/feature-request.ts). */
  featureRequestCallEnabled?: boolean;
  [key: string]: unknown;
}

/** Long enough to collapse a page's mount burst, short enough to stay honest. */
const TTL_MS = 30_000;

let cached: { prefix: string; data: PublicConfig; at: number } | null = null;
let inflight: { prefix: string; promise: Promise<PublicConfig | null> } | null = null;

/** Drop the cache — call after a settings save that changes this payload. */
export function invalidatePublicConfig(): void {
  cached = null;
}

function fresh(prefix: string): PublicConfig | null {
  if (!cached || cached.prefix !== prefix) return null;
  if (Date.now() - cached.at >= TTL_MS) return null;
  return cached.data;
}

/**
 * Fresh-or-fetch, shared. Exported so the caching rules can be exercised
 * without a DOM — the hook below is a thin wrapper over this.
 */
export function getPublicConfig(prefix: string): Promise<PublicConfig | null> {
  const hit = fresh(prefix);
  if (hit) return Promise.resolve(hit);
  return load(prefix);
}

function load(prefix: string): Promise<PublicConfig | null> {
  if (inflight && inflight.prefix === prefix) return inflight.promise;
  const promise = fetch(`${prefix}/api/config/public`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data: PublicConfig | null) => {
      if (data) cached = { prefix, data, at: Date.now() };
      return data;
    })
    .catch(() => null)
    .finally(() => {
      inflight = null;
    });
  inflight = { prefix, promise };
  return promise;
}

/**
 * Read the shared public config. Returns null while loading, and permanently
 * null for anonymous visitors — the same value they got from the 401 before,
 * without the request.
 */
/**
 * `isProEnabled` for one meeting: true on a Pro plan, and on FREE for the
 * district's released meeting — where the trial's tools (Minute Maker, the
 * Quality Reviews) run. For those tools' entry points only; anything else Pro
 * keeps reading `isProEnabled`, because the trial covers nothing else and the
 * server would refuse it.
 */
export function useProEnabledFor(meetingId: string | null | undefined): boolean {
  const { isProEnabled, plan, tenantSlug } = useRole();
  const config = usePublicConfig(tenantSlug ? `/${tenantSlug}` : "");
  if (isProEnabled) return true;
  return plan === "FREE" && !!meetingId && config?.freeReleasedMeetingId === meetingId;
}

/**
 * FREE's one release, as it bears on THIS meeting: when the district already
 * spent it on a different meeting and this one is still a draft, publishing or
 * moving it to review will be refused. Returns what the editor needs to say so
 * up front — the same copy the server's refusal uses — or null when nothing
 * blocks (any paid plan, release unused, this is the released meeting, or the
 * meeting is already out of DRAFT). The server stays the authority.
 */
export function useFreeReleaseBlock(meeting: {
  id: string;
  status: string;
}): { released: ReleasedMeetingRef; message: string } | null {
  const { plan, tenantSlug } = useRole();
  const config = usePublicConfig(tenantSlug ? `/${tenantSlug}` : "");
  if (plan !== "FREE" || meeting.status !== "DRAFT") return null;
  const usedOn = config?.freeReleasedMeetingId ?? null;
  if (!usedOn || usedOn === meeting.id) return null;
  const released = config?.freeReleasedMeeting ?? null;
  if (!released) return null;
  return {
    released,
    message:
      "The Free plan includes one released meeting — moved to review or published — " +
      `and your district has used it on ${releasedMeetingPhrase(released)}. Upgrade to publish this one.`,
  };
}

/**
 * What anonymous visitors will see of one meeting, for editor notices. On
 * FREE the released meeting — or, before any release, the meeting about to
 * claim it — gets the district's chosen mode; every other meeting gets the
 * archive-wide one. Undefined while the config loads.
 */
export function archiveModeForMeeting(
  config: PublicConfig | null,
  plan: string | null | undefined,
  meetingId: string,
): PublicConfig["publicArchiveMode"] {
  if (!config) return undefined;
  if (plan === "FREE") {
    const released = config.freeReleasedMeetingId ?? null;
    if (released === null || released === meetingId) return config.releasedMeetingArchiveMode;
  }
  return config.publicArchiveMode;
}

export function usePublicConfig(prefix: string): PublicConfig | null {
  const { user } = useRole();
  const authenticated = !!user;
  // Only the ASYNC result needs state. A warm cache is read during render, so
  // the common case — a later component mounting into an already-populated
  // cache — resolves in one pass instead of rendering empty and then setting
  // state to the value that was available all along.
  const [fetched, setFetched] = useState<PublicConfig | null>(null);
  const hit = authenticated ? fresh(prefix) : null;

  useEffect(() => {
    if (!authenticated || fresh(prefix)) return;
    let alive = true;
    load(prefix).then((data) => {
      if (alive && data) setFetched(data);
    });
    return () => {
      alive = false;
    };
  }, [prefix, authenticated]);

  if (!authenticated) return null;
  return hit ?? fetched;
}
