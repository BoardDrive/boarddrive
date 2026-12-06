"use client";

/**
 * Shared client-side reader for `GET /api/settings`.
 *
 * The three seeded settings panels (Settings, Meeting Tools, AI Tools) are
 * server-rendered with a snapshot by `loadSettingsSnapshot()` in
 * settings-bootstrap.ts, and skip their fetch entirely when they get one —
 * that is what `initialSettings === null` means: "the server render could not
 * produce one, go and fetch".
 *
 * The settings MODAL, which is now the primary way users reach these panels,
 * is a lazily-loaded client component and has no server render to seed from.
 * So every panel it opened hit the fetch path, showed "Loading settings…",
 * and only then painted the form. Worse, the modal remounts `PanelBody` on
 * every panel change, so tabbing Settings → Meeting Tools → Settings paid for
 * three identical reads of the same handful of rows.
 *
 * This collapses that to one. Concurrent callers share an in-flight request,
 * later mounts read the resolved snapshot synchronously during render (so
 * there is no loading flash at all), and a save invalidates it.
 *
 * There is deliberately NO TTL. The cache's whole lifetime is a settings
 * session, and the only thing that can make it stale is a write from these
 * same panels — which calls `invalidateSettingsSnapshot()`. A TTL would add a
 * staleness window without removing that requirement.
 */

type Snapshot = Record<string, string>;

let cached: { slug: string; data: Snapshot } | null = null;
let inflight: { slug: string; promise: Promise<Snapshot | null> } | null = null;

/**
 * Drop the cache. MUST be called after any successful settings write, or a
 * panel remounting later in the same session paints the pre-save values.
 */
export function invalidateSettingsSnapshot(): void {
  cached = null;
  inflight = null;
}

/**
 * The snapshot if it is already loaded, without starting a request.
 *
 * Read during render so a panel mounting into a warm cache seeds itself in one
 * pass, instead of rendering a spinner and then setting state to the value
 * that was available all along.
 */
export function peekSettingsSnapshot(slug: string | null): Snapshot | null {
  if (!cached || cached.slug !== (slug ?? "")) return null;
  return cached.data;
}

/**
 * Fresh-or-fetch, shared. `fetcher` is passed in rather than imported so this
 * module stays free of the api-client and is trivially testable.
 */
export function readSettingsSnapshot(
  slug: string | null,
  fetcher: () => Promise<Snapshot>
): Promise<Snapshot | null> {
  const key = slug ?? "";
  const hit = peekSettingsSnapshot(slug);
  if (hit) return Promise.resolve(hit);
  if (inflight && inflight.slug === key) return inflight.promise;

  const promise = fetcher()
    .then((data) => {
      if (data) cached = { slug: key, data };
      return data;
    })
    .finally(() => {
      inflight = null;
    });
  inflight = { slug: key, promise };
  return promise;
}
