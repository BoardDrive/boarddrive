"use client";

import { useMemo, useRef } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { guideVideo } from "@/lib/help/guides";
import { HELP_TOPICS } from "@/lib/help/registry";
import { createApi } from "@/lib/api-client";
import { useRole } from "@/lib/role-context";
import { HELP_VIDEO_PROGRESS_EVENT } from "@/components/help-reward-nav-card";
import type { HelpVideoProgress } from "@/lib/help/reward-config";

/**
 * Plays a help topic's video, opened from the "Watch video" button next to
 * "Show me" (src/components/help-panel.tsx, src/app/help/help-client.tsx,
 * src/components/command-panel.tsx).
 *
 * A topic with a guide plays the guide's video from the public help Blob
 * store — the same file the help site plays, captions included — so the two
 * can never show different videos. Only a topic without a guide falls back to
 * a platform-admin upload, streamed from the auth-gated route that also
 * serves the admin's own preview in Settings → Help Content.
 *
 * A guide video also reports when it starts and when it ends, which is what
 * the "watched" ticks and the help-video gift card count
 * (src/lib/help/rewards.ts). The server decides whether an ending counts;
 * this only tells it. Reporting is best-effort — a failure never interrupts
 * the video.
 */
export function HelpVideoDialog({
  topicId,
  title,
  onClose,
  onProgress,
}: {
  topicId: string;
  title: string;
  onClose: () => void;
  /** Called with the updated progress after a start or finish is recorded. */
  onProgress?: (progress: HelpVideoProgress) => void;
}) {
  const guideSlug = HELP_TOPICS.find((t) => t.id === topicId)?.guide;
  const guide = guideVideo(guideSlug);
  const { tenantSlug } = useRole();
  // Deferred refresh: recording a view changes nothing the page around the
  // dialog renders, so it must not re-render the app behind a playing video.
  const api = useMemo(() => createApi(tenantSlug, { deferRefresh: true }), [tenantSlug]);
  const started = useRef(false);

  const record = (action: "start" | "complete") => {
    if (!guideSlug) return;
    api.helpVideos
      .record(guideSlug, action)
      .then((p) => {
        onProgress?.(p);
        // The sidebar's gift card nudge listens for this.
        window.dispatchEvent(new CustomEvent(HELP_VIDEO_PROGRESS_EVENT, { detail: p }));
      })
      .catch(() => {});
  };
  return (
    <Dialog open={true} onOpenChange={(v) => !v && onClose()}>
      {/* Same width as the Settings modal (SETTINGS_FOOTPRINT), edge-to-edge
          below `md`. Height is deliberately NOT matched: Settings is a fixed
          h-[min(90vh,950px)] panel, and pinning a 16:9 video to that would
          letterbox it. The video sizes itself and the cap keeps the whole
          dialog inside the same 90vh envelope, less the header. */}
      <DialogContent
        className="max-w-[100vw] rounded-none p-0 md:max-w-[1080px] md:rounded-lg"
        showCloseButton
      >
        <div className="px-5 py-4" style={{ borderBottom: "1px solid var(--border-light)" }}>
          <DialogTitle style={{ color: "var(--text)", fontSize: "0.9375rem" }}>{title}</DialogTitle>
        </div>
        {guide ? (
          <video
            controls
            autoPlay
            // The captions file is on another origin; CORS mode lets the
            // <track> load (the store answers Access-Control-Allow-Origin: *).
            crossOrigin="anonymous"
            src={guide.mp4}
            poster={guide.poster}
            onPlay={() => {
              if (started.current) return;
              started.current = true;
              record("start");
            }}
            onEnded={() => record("complete")}
            className="w-full"
            style={{ maxHeight: "calc(90vh - 3.5rem)", background: "#000" }}
          >
            <track kind="captions" src={guide.vtt} srcLang="en" label="English" />
          </video>
        ) : (
          <video
            controls
            autoPlay
            src={`/api/help/topics/${topicId}/video`}
            className="w-full"
            style={{ maxHeight: "calc(90vh - 3.5rem)", background: "#000" }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
