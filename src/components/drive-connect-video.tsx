"use client";

/**
 * The "how BoardDrive syncs with Google Drive" explainer, shown by
 * `DriveConnectModal` in the gap between a folder pick and the checklist that
 * follows it.
 *
 * That gap is real work, not a pause: share → save → write-test all run the
 * moment the folder is picked (`useDriveFolderSetup`, started by the caller,
 * not this component), and the three-row checklist that used to appear
 * immediately was really a progress bar for a request round trip most
 * districts have no reason to watch. This plays instead, and the checklist
 * appears once it ends — by then the real work has usually already finished,
 * so what the district sees next is closer to a receipt than a wait. On the
 * rare run that is still slow, `DriveFolderSetupSteps` falls back to genuine
 * live progress with no code path change: it renders whatever `useDriveFolderSetup`
 * has already reached, spinner and all, the moment it is finally shown.
 *
 * `onEnded` is the one callback this component promises to fire. `onError`
 * routes to the same callback: a blocked script, a bad network, a dead
 * playback id all fail the SAME way — the setup that is actually happening in
 * the background must not wait on a video that isn't going to play — so this
 * treats "could not show the video" as "show the checklist now" rather than
 * a dead end. There is no user-facing skip: the point is unhurried context on
 * a district's own timeline, and pairing that with a manual "skip past it"
 * control would just teach people to reach for it immediately.
 *
 * That fail-open behavior is deliberately silent to the district — but it was
 * ALSO silent to us, which is its own bug: a broken video failed by looking
 * exactly like a fast one (a brief flash, straight to the checklist), with
 * nothing in the console to tell the two apart. `logPlaybackError` fixes
 * that half without changing the fallback itself. The one real case hit so
 * far was the CSP: `<mux-player>` fetches its manifest and segments from
 * stream.mux.com, which next.config.ts's connect-src (and, for the <video>
 * element's own src — a blob: URL from MSE, or Safari's direct HLS URL —
 * its media-src) did not allow, so every load was silently dropped by the
 * browser before mux-player ever saw player-side. Fixed there; kept here
 * because a playback id can just as easily be wrong tomorrow.
 */

import MuxPlayer from "@mux/mux-player-react";
import { DRIVE_CONNECT_VIDEO_PLAYBACK_ID } from "@/lib/constants";

/**
 * The player's `error` event carries no detail of its own (it's a plain DOM
 * Event) — what actually explains the failure sits on the element's own
 * `.error` getter, the same place a native `<video>` puts a `MediaError`.
 * Logged rather than thrown: whatever this finds out, the caller still needs
 * to fall through to `onEnded` — a video that cannot be explained still must
 * not block Drive setup any more than one that can.
 */
function logPlaybackError(event: Event) {
  const mediaError = (event.target as { error?: unknown } | null)?.error;
  console.error("[drive-connect-video] playback failed, revealing the checklist early:", mediaError ?? event);
}

export default function DriveConnectVideo({ onEnded }: { onEnded: () => void }) {
  return (
    <div
      className="mb-4 overflow-hidden rounded-xl"
      style={{ border: "1px solid var(--border-light)", background: "black" }}
    >
      <MuxPlayer
        playbackId={DRIVE_CONNECT_VIDEO_PLAYBACK_ID}
        streamType="on-demand"
        autoPlay="muted"
        muted
        noVolumePref
        accentColor="#3d5f99"
        primaryColor="#f7fafc"
        // Square, not widescreen — this is the actual shape of the asset at
        // DRIVE_CONNECT_VIDEO_PLAYBACK_ID. Forcing 16:9 here would have
        // letterboxed it inside a wrong-shaped box for no reason.
        style={{ aspectRatio: "1 / 1", width: "100%", display: "block" }}
        onEnded={onEnded}
        onError={(event) => {
          logPlaybackError(event);
          onEnded();
        }}
      />
    </div>
  );
}
