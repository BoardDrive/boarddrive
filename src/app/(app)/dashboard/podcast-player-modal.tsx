"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

interface PodcastPlayerModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  src: string;
  title: string;
  subtitle?: string;
}

const SKIP_SECONDS = 15;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * Big-button audio player for board members listening on the go — assumes a
 * phone screen and someone who shouldn't have to look closely or tap
 * precisely (e.g. driving). Three large controls (skip back, play/pause,
 * skip forward) plus a scrubber; no secondary menus or fine controls.
 */
export default function PodcastPlayerModal({
  open,
  onOpenChange,
  src,
  title,
  subtitle,
}: PodcastPlayerModalProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // The caller only mounts this component while the player is open (and
  // unmounts it on close, which stops the <audio> element for free), so a
  // fresh mount already starts from the clean useState() initial values
  // above — no reset-on-open effect needed. Just try to start playback: the
  // tap that opened the player counts as the user gesture, so autoplay is
  // usually allowed; if the browser blocks it anyway, the big Play button
  // still works.
  useEffect(() => {
    audioRef.current?.play().catch(() => {
      // Autoplay blocked — fine, the player just opens paused.
    });
  }, []);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play();
    } else {
      el.pause();
    }
  };

  const skip = (delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    const max = duration || el.duration || 0;
    el.currentTime = Math.min(Math.max(0, el.currentTime + delta), max);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton
        className="max-w-[calc(100%-2rem)] gap-6 rounded-2xl p-6 sm:max-w-sm"
      >
        <audio
          ref={audioRef}
          src={src}
          preload="auto"
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onWaiting={() => setLoading(true)}
          onPlaying={() => setLoading(false)}
          onCanPlay={() => setLoading(false)}
          onEnded={() => setPlaying(false)}
          onError={() => {
            setError(true);
            setLoading(false);
          }}
        />

        <div className="text-center">
          <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-primary-100 text-primary-700">
            <Mic className="size-7" strokeWidth={1.75} />
          </div>
          <DialogTitle className="mt-3 text-lg leading-snug">{title}</DialogTitle>
          <DialogDescription className="mt-0.5">
            {subtitle ?? "Podcast Briefing"}
          </DialogDescription>
        </div>

        {error ? (
          <p className="text-center text-sm text-danger">
            Couldn&apos;t load the audio. Check your connection and try again.
          </p>
        ) : (
          <>
            {/* Big controls — sized for a thumb, not a cursor */}
            <div className="flex items-center justify-center gap-6">
              <button
                type="button"
                onClick={() => skip(-SKIP_SECONDS)}
                aria-label={`Back ${SKIP_SECONDS} seconds`}
                className="relative flex size-16 shrink-0 items-center justify-center rounded-full bg-surface-warm text-text transition-transform active:scale-95"
              >
                <RotateCcw className="size-8" strokeWidth={1.5} />
                <span className="absolute text-[10px] font-bold">{SKIP_SECONDS}</span>
              </button>

              <button
                type="button"
                onClick={togglePlay}
                aria-label={playing ? "Pause" : "Play"}
                className="flex size-24 shrink-0 items-center justify-center rounded-full bg-primary-700 text-white shadow-lg transition-transform active:scale-95"
              >
                {loading && !playing ? (
                  <Loader2 className="size-10 animate-spin" />
                ) : playing ? (
                  <Pause className="size-10" fill="currentColor" />
                ) : (
                  <Play className="size-10 translate-x-0.5" fill="currentColor" />
                )}
              </button>

              <button
                type="button"
                onClick={() => skip(SKIP_SECONDS)}
                aria-label={`Forward ${SKIP_SECONDS} seconds`}
                className="relative flex size-16 shrink-0 items-center justify-center rounded-full bg-surface-warm text-text transition-transform active:scale-95"
              >
                <RotateCw className="size-8" strokeWidth={1.5} />
                <span className="absolute text-[10px] font-bold">{SKIP_SECONDS}</span>
              </button>
            </div>

            {/* Scrubber */}
            <div className="space-y-1.5">
              <input
                type="range"
                min={0}
                max={duration || 0}
                step={1}
                value={Math.min(currentTime, duration || 0)}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  const el = audioRef.current;
                  if (el) el.currentTime = value;
                  setCurrentTime(value);
                }}
                className="h-8 w-full cursor-pointer accent-primary-700"
                aria-label="Seek"
              />
              <div className="flex justify-between text-sm font-medium tabular-nums text-muted-foreground">
                <span>{formatTime(currentTime)}</span>
                <span>{formatTime(duration)}</span>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
