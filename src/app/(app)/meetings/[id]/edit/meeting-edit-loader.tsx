"use client";

import { AGENDA_EDITOR_ROLES } from "@/lib/permissions";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { Meeting } from "@/lib/types";
import type { ToolsVisibilityConfig } from "@/lib/tools-config";
import { isDemoPath } from "@/lib/demo/constants";
import { resetDemoState } from "@/lib/demo/store";
import { useRole } from "@/lib/role-context";
import { signalRoutePageReady } from "@/lib/route-skeleton";
import { useTenantApiPrefix } from "@/lib/use-tenant-api-prefix";
import {
  peekMeetingEditData,
  consumeMeetingEditData,
  fetchMeetingEditData,
  prefetchMeetingEditData,
} from "@/lib/use-meeting-edit-prefetch";
import { parseEditorUrl } from "@/lib/editor-url";
import { loadWithRetry } from "@/lib/fetch-with-timeout";
import { useOnReveal } from "@/lib/use-on-reveal";
import { meetingBuilderChunk } from "./meeting-builder-chunk";
import { DelayedLoader } from "@/components/delayed-loader";
import { EditorLoader } from "@/components/editor-loader";

// Early start. On a direct load (bookmark, refresh, an emailed link) this file
// arrives long before the component below can run an effect: the app chrome
// around it is still streaming from the server, and nothing inside it hydrates
// until that finishes. The address bar already says which meeting is wanted,
// so the data request and the editor's code start here, now, and the effects
// below find them running (fetchMeetingEditData joins the request in flight).
//
// On a navigation from another page this file was loaded earlier, while the
// URL was something else, so this does nothing and the hover warm-up covers it.
// The request is the same one the loader would make: /edit-data decides who
// may read it, and answers 403 to anyone the loader would have bounced.
if (typeof window !== "undefined") {
  const target = parseEditorUrl(window.location.pathname);
  if (target?.kind === "meeting") {
    prefetchMeetingEditData(target.prefix, target.meetingId);
    void meetingBuilderChunk.load().catch(() => {});
  }
}

// Roles allowed into the agenda editor — mirrors EDITOR_ROLES in
// /api/meetings/[id]/edit-data, which is the authoritative gate (it re-reads
// the user's row from the tenant database on every call). This client-side
// copy only decides UX: it bounces obvious non-editors to the viewer without
// waiting for the API to say 403.
const EDITOR_ROLES = AGENDA_EDITOR_ROLES;

/**
 * Client loader for the agenda editor. Reads a hover-prefetched meeting from the
 * shared cache (instant) or fetches it on mount (cold), then hands identical
 * data to MeetingBuilderClient.
 *
 * Access control lives in /api/meetings/[id]/edit-data, not here: the role
 * from useRole() is the JWT claim, which can lag a demotion by up to
 * ROLE_REFRESH_TTL_MS. A stale editor role renders this shell, but the API
 * re-verifies the user row and answers 403, which we turn into a redirect to
 * the read-only meeting page — so no agenda data ever reaches a demoted user.
 *
 * Cold client navigations keep the previous page under the top progress bar
 * until this loader mounts; while the cold fetch runs the bar keeps running
 * until MeetingBuilderClient's ContentReveal fires, and the page skeleton
 * appears only if the wait outlasts DelayedLoader's delay.
 */
export default function MeetingEditLoader({ id }: { id: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const { role, user } = useRole();
  const prefix = useTenantApiPrefix();
  const onDemo = isDemoPath(pathname);
  const isEditor = EDITOR_ROLES.includes(role);
  // Read the hover-warmed cache in a lazy initializer so a prefetched meeting
  // renders the editor on the very first paint — no skeleton flash. Cold loads
  // start null and fetch in the effect below. peek (not a destructive take):
  // StrictMode double-invokes this initializer, and a destructive read would
  // hand the payload to the discarded first call and null to the one that
  // sticks — refetching warm data and showing the skeleton anyway. The
  // consume-once delete happens in the effect below instead.
  const [payload, setPayload] = useState<{
    meeting: Meeting;
    toolsConfig: ToolsVisibilityConfig;
    qualityReviewAvailable: boolean;
  } | null>(() => {
    const peeked = peekMeetingEditData(id);
    if (!peeked) return null;
    return {
      meeting: peeked.meeting,
      toolsConfig: peeked.toolsConfig,
      qualityReviewAvailable: peeked.qualityReviewAvailable === true,
    };
  });
  const [notFound, setNotFound] = useState(false);
  const [failed, setFailed] = useState(false);
  // 403 from edit-data (or a non-editor role claim): send to the viewer.
  const [forbidden, setForbidden] = useState(false);
  // Data arrived via a cold fetch — give the editor a short scoped fade so it
  // reads as arriving rather than popping. Warm (prefetched) hydrations
  // render on first paint with no animation.
  const [coldArrival, setColdArrival] = useState(false);
  // Bumped by "Try again" to re-arm the fetch effect after a transient failure.
  const [attempt, setAttempt] = useState(0);
  // The editor's code downloads alongside the data rather than before it.
  // Already in memory on the warm path (hover prefetch loads it too).
  const [MeetingBuilderClient, setMeetingBuilderClient] = useState(() => meetingBuilderChunk.get());

  useEffect(() => {
    if (MeetingBuilderClient || !isEditor) return;
    let cancelled = false;
    meetingBuilderChunk.load().then(
      (Editor) => {
        if (!cancelled) setMeetingBuilderClient(() => Editor);
      },
      (err) => {
        console.error("[editor-loader] editor chunk failed to load:", err);
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [MeetingBuilderClient, isEditor, attempt]);

  // Drop the cache entry once we're actually mounted, so a return visit
  // within the TTL re-fetches fresh instead of hydrating from pre-edit data.
  useEffect(() => {
    consumeMeetingEditData(id);
  }, [id]);

  // A signed-in non-editor goes to the read-only page. A signed-OUT visitor is
  // left alone: on a district URL the page guard is running beside this shell
  // (GUARD_BESIDE in scripts/gen-tenant-routes.mjs) and is about to send them
  // to this district's login with this page as the way back. Bouncing them to
  // the viewer first would lose that.
  const signedIn = !!user;
  useEffect(() => {
    if ((signedIn && !isEditor) || forbidden) {
      router.replace(`${prefix}/meetings/${id}`);
    }
  }, [signedIn, isEditor, forbidden, router, prefix, id]);

  // Terminal error branches never mount ContentReveal — finish the top
  // progress bar so it does not sit until the safety timeout. The forbidden
  // branch deliberately does NOT signal: it is redirecting.
  useEffect(() => {
    if (notFound || failed) signalRoutePageReady(pathname);
  }, [notFound, failed, pathname]);

  // A stale localStorage copy may point at a deleted meeting id; re-seed once.
  useEffect(() => {
    if (!onDemo || !notFound || attempt > 0) return;
    resetDemoState();
    setNotFound(false);
    setAttempt(1);
  }, [onDemo, notFound, attempt]);

  useEffect(() => {
    if (payload || !isEditor) return; // warm path already hydrated / redirecting
    let cancelled = false;
    loadWithRetry(() => fetchMeetingEditData(prefix, id), () => cancelled).then(
      (result) => {
        if (cancelled) return;
        if (result.ok) {
          setColdArrival(true);
          setPayload({
            meeting: result.data.meeting,
            toolsConfig: result.data.toolsConfig,
            qualityReviewAvailable: result.data.qualityReviewAvailable === true,
          });
        } else if (result.reason === "notfound") setNotFound(true);
        else if (result.reason === "forbidden") setForbidden(true);
        else setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
    // Re-run on id/prefix change or a "Try again" click (attempt bump).
    // `payload` is intentionally not a dep (we don't want to re-fetch after hydration).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, prefix, attempt, isEditor]);

  // Coming back to this page after leaving it — most often Back from an item
  // you just edited. Next keeps the page alive while you are away (see
  // useOnReveal), so without this the editor reappears with the agenda as it
  // was before you left: a renamed item shows its old title until a reload.
  // Take the fresh copy the item editor's Back prefetched, or fetch one, and
  // remount the editor on it — MeetingBuilderClient seeds its state once from
  // `initialMeeting`. Unchanged data keeps the editor as it is. A failed
  // fetch keeps what is on screen rather than replacing it with an error.
  const [generation, setGeneration] = useState(0);
  useOnReveal(() => {
    if (!isEditor) return;
    const apply = (data: {
      meeting: Meeting;
      toolsConfig: ToolsVisibilityConfig;
      qualityReviewAvailable?: boolean;
    }) => {
      consumeMeetingEditData(id);
      const next = {
        meeting: data.meeting,
        toolsConfig: data.toolsConfig,
        qualityReviewAvailable: data.qualityReviewAvailable === true,
      };
      if (payload && JSON.stringify(payload) === JSON.stringify(next)) return;
      setPayload(next);
      setGeneration((g) => g + 1);
    };
    const warm = peekMeetingEditData(id);
    if (warm) {
      apply(warm);
      return;
    }
    void fetchMeetingEditData(prefix, id).then((result) => {
      if (result.ok) apply(result.data);
    });
  });

  // Redirecting — render nothing; the top bar covers the wait.
  if (!isEditor || forbidden) {
    return null;
  }

  if (notFound) {
    return (
      <div className="max-w-5xl mx-auto px-6 py-10">
        <p style={{ color: "var(--text-muted)" }}>Meeting not found.</p>
        <Link
          href={`${prefix}/dashboard`}
          className="mt-2 inline-block text-sm"
          style={{ color: "var(--primary-500)" }}
        >
          &larr; Back to Meetings
        </Link>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="max-w-5xl mx-auto px-6 py-10">
        <p style={{ color: "var(--text-muted)" }}>
          Couldn&apos;t load this meeting. Check your connection and try again.
        </p>
        <button
          type="button"
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
          className="mt-2 inline-block text-sm"
          style={{ color: "var(--primary-500)" }}
        >
          Try again
        </button>
      </div>
    );
  }

  // Cold fetch still in flight — the top progress bar keeps running until
  // ContentReveal mounts below; a slow fetch also gets the logo.
  if (!payload || !MeetingBuilderClient) {
    const loader = <EditorLoader label="the agenda editor" />;
    if (onDemo) return loader;
    return <DelayedLoader coldBoot>{loader}</DelayedLoader>;
  }

  return (
    <div className={coldArrival ? "content-pop-in" : undefined}>
      <MeetingBuilderClient
        key={generation}
        initialMeeting={payload.meeting}
        role={role}
        initialToolsConfig={payload.toolsConfig}
        qualityReviewAvailable={payload.qualityReviewAvailable}
      />
    </div>
  );
}
