"use client";

import { AGENDA_EDITOR_ROLES } from "@/lib/permissions";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useRole } from "@/lib/role-context";
import { signalRoutePageReady } from "@/lib/route-skeleton";
import {
  peekItemEditData,
  consumeItemEditData,
  fetchItemEditData,
  prefetchItemEditData,
  type ItemEditPayload,
} from "@/lib/use-item-edit-prefetch";
import { parseEditorUrl } from "@/lib/editor-url";
import { loadWithRetry } from "@/lib/fetch-with-timeout";
import { useOnReveal } from "@/lib/use-on-reveal";
import { ITEM_UPDATED_EXTERNALLY_EVENT } from "@/lib/tenant-data-freshness";
import { itemEditorChunk } from "./item-editor-chunk";
import { DelayedLoader } from "@/components/delayed-loader";
import { EditorLoader } from "@/components/editor-loader";

// Early start, for a direct load of an item's URL: begin the data request and
// the editor's code as soon as this file arrives rather than after the app
// chrome has streamed in and hydrated. See the same block in
// meeting-edit-loader.tsx for the reasoning; the effects below join it.
if (typeof window !== "undefined") {
  const target = parseEditorUrl(window.location.pathname);
  if (target?.kind === "item") {
    prefetchItemEditData(target.prefix, target.meetingId, target.itemId);
    void itemEditorChunk.load().catch(() => {});
  }
}

// Roles allowed into the item editor — mirrors EDITOR_ROLES in
// /api/meetings/[id]/items/[itemId]/edit-data, which is the authoritative
// gate (it re-reads the user's row from the tenant database on every call).
// This client-side copy only decides UX: it bounces obvious non-editors to
// the viewer without waiting for the API to say 403.
const EDITOR_ROLES = AGENDA_EDITOR_ROLES;

/**
 * Client loader for the item editor. Reads a hover-prefetched item from the
 * shared cache (instant) or fetches it on mount (cold), then hands identical
 * data to ItemEditorClient.
 *
 * Access control lives in /api/meetings/[id]/items/[itemId]/edit-data, not
 * here: the role from useRole() is the JWT claim, which can lag a demotion by
 * up to ROLE_REFRESH_TTL_MS. A stale editor role renders this shell, but the
 * API re-verifies the user row and answers 403, which we turn into a redirect
 * to the read-only meeting page — so no agenda data ever reaches a demoted
 * user.
 *
 * Cold client navigations keep the previous page under the top progress bar
 * until this loader mounts; while the cold fetch runs the bar keeps running
 * until ItemEditorClient's ContentReveal fires, and the page skeleton appears
 * only if the wait outlasts DelayedLoader's delay.
 */
export default function ItemEditLoader({ id, itemId }: { id: string; itemId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const { role, tenantSlug, user } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const isEditor = EDITOR_ROLES.includes(role);
  // Read the hover-warmed cache in a lazy initializer so a prefetched item
  // renders the editor on the very first paint — no skeleton flash. Cold loads
  // start null and fetch in the effect below. peek (not a destructive take):
  // StrictMode double-invokes this initializer, and a destructive read would
  // hand the payload to the discarded first call and null to the one that
  // sticks — refetching warm data and showing the skeleton anyway. The
  // consume-once delete happens in the effect below instead.
  const [payload, setPayload] = useState<ItemEditPayload | null>(() =>
    peekItemEditData(itemId),
  );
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
  const [ItemEditorClient, setItemEditorClient] = useState(() => itemEditorChunk.get());

  useEffect(() => {
    if (ItemEditorClient || !isEditor) return;
    let cancelled = false;
    itemEditorChunk.load().then(
      (Editor) => {
        if (!cancelled) setItemEditorClient(() => Editor);
      },
      (err) => {
        console.error("[editor-loader] editor chunk failed to load:", err);
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [ItemEditorClient, isEditor, attempt]);

  // Drop the cache entry once we're actually mounted, so a return visit
  // within the TTL re-fetches fresh instead of hydrating from pre-edit data.
  useEffect(() => {
    consumeItemEditData(itemId);
  }, [itemId]);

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

  useEffect(() => {
    if (payload || !isEditor) return; // warm path already hydrated / redirecting
    let cancelled = false;
    loadWithRetry(() => fetchItemEditData(prefix, id, itemId), () => cancelled).then(
      (result) => {
        if (cancelled) return;
        if (result.ok) {
          setColdArrival(true);
          setPayload(result.data);
        } else if (result.reason === "notfound") setNotFound(true);
        else if (result.reason === "forbidden") setForbidden(true);
        else setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
    // Re-run on id/itemId/prefix change or a "Try again" click (attempt bump).
    // `payload` is intentionally not a dep (we don't want to re-fetch after hydration).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, itemId, prefix, attempt, isEditor]);

  // A write to THIS item from somewhere other than this editor — today, only
  // the Quality Review panel's "Fix this" (see dispatchItemUpdatedExternally).
  // ItemEditorClient seeds its own state once from `initialItem` and has no
  // way to notice a write it did not make itself, so clearing `payload` here
  // unmounts it and the fetch effect above reloads it fresh on the next
  // render — a forced remount rather than trying to patch live state under a
  // user who may be mid-edit elsewhere on the same item.
  useEffect(() => {
    function onExternalUpdate(e: Event) {
      const detail = (e as CustomEvent<{ itemId: string }>).detail;
      if (detail?.itemId !== itemId) return;
      setPayload(null);
      setColdArrival(true);
      setAttempt((n) => n + 1);
    }
    window.addEventListener(ITEM_UPDATED_EXTERNALLY_EVENT, onExternalUpdate);
    return () => window.removeEventListener(ITEM_UPDATED_EXTERNALLY_EVENT, onExternalUpdate);
  }, [itemId]);

  // Coming back to this item after leaving it (browser Back from the agenda,
  // or reopening the same item). Next keeps the page alive while you are away
  // (see useOnReveal), so ItemEditorClient — which seeds its state once from
  // `initialItem` — would show the item as it was before any edit made
  // elsewhere, e.g. a title changed on the agenda page. Fetch it again and
  // remount on the fresh copy when it differs; a failed fetch keeps what is
  // on screen.
  const [generation, setGeneration] = useState(0);
  useOnReveal(() => {
    if (!isEditor) return;
    const apply = (next: ItemEditPayload) => {
      consumeItemEditData(itemId);
      if (payload && JSON.stringify(payload) === JSON.stringify(next)) return;
      setPayload(next);
      setGeneration((g) => g + 1);
    };
    const warm = peekItemEditData(itemId);
    if (warm) {
      apply(warm);
      return;
    }
    void fetchItemEditData(prefix, id, itemId).then((result) => {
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
        <p style={{ color: "var(--text-muted)" }}>Item not found.</p>
        <Link
          href={`${prefix}/meetings/${id}/edit`}
          className="mt-2 inline-block text-sm"
          style={{ color: "var(--primary-500)" }}
        >
          &larr; Back to the meeting
        </Link>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="max-w-5xl mx-auto px-6 py-10">
        <p style={{ color: "var(--text-muted)" }}>
          Couldn&apos;t load this item. Check your connection and try again.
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
  if (!payload || !ItemEditorClient) {
    return (
      <DelayedLoader coldBoot>
        <EditorLoader label="the item editor" />
      </DelayedLoader>
    );
  }

  return (
    <div className={coldArrival ? "content-pop-in" : undefined}>
      <ItemEditorClient
        key={generation}
        meetingId={payload.meetingId}
        meetingTitle={payload.meetingTitle}
        meetingDate={payload.meetingDate}
        meetingTime={payload.meetingTime}
        meetingStatus={payload.meetingStatus}
        sectionId={payload.sectionId}
        sectionIsPrivate={payload.sectionIsPrivate}
        sections={payload.sections}
        quickNavSections={payload.quickNavSections}
        qualityReviewAvailable={payload.qualityReviewAvailable}
        initialItem={payload.item}
        createdByName={payload.createdByName}
        createdByImage={payload.createdByImage ?? null}
        role={role}
        userId={user?.id ?? ""}
        aiItemSummaryEnabled={payload.aiItemSummaryEnabled}
        aiTargetedReviewEnabled={payload.aiTargetedReviewEnabled}
        aiReviewWritingEnabled={payload.aiReviewWritingEnabled}
        googleDriveConfigured={payload.googleDriveConfigured}
        drivePickerConfig={payload.drivePickerConfig}
        tenantId={payload.tenantId}
        fileWritesTo={payload.fileWritesTo}
        hostedStorageConfigured={payload.hostedStorageConfigured}
        driveUploadsEnabled={payload.driveUploadsEnabled}
      />
    </div>
  );
}
