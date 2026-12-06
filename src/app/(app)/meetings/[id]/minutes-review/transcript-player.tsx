"use client";

/**
 * The three playback engines behind the Minute Maker shelf's player — see
 * `TranscriptPlayback` in src/lib/minutes-source-window.ts.
 *
 *   AudioEngine    the uploaded or Drive recording, streamed with byte ranges
 *   YouTubeEngine  the video, embedded from youtube-nocookie
 *   SpeechEngine   no recording: the lines read aloud by a cloud voice
 *
 * They draw no controls of their own (the YouTube frame aside, which YouTube
 * requires to stay visible). The shelf drives all three through one handle —
 * play, pause, seek — and each reports its status the same way, so the dock's
 * buttons, seek bar and line highlight work identically whatever is playing.
 * Positions are in the engine's own clock: for YouTube that is the video's,
 * which the shelf converts using the run's sync offset.
 */

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";

import type { TranscriptLine } from "@/lib/minutes-source-window";

export interface EngineHandle {
  play(): void;
  pause(): void;
  /** Move to `ms` (engine clock); `andPlay` starts playback there. */
  seek(ms: number, andPlay?: boolean): void;
}

export interface EngineStatus {
  positionMs: number | null;
  durationMs: number | null;
  playing: boolean;
  /** Buffering, or the voice preparing its next lines. */
  busy: boolean;
  error: string | null;
}

export const IDLE_STATUS: EngineStatus = {
  positionMs: null,
  durationMs: null,
  playing: false,
  busy: false,
  error: null,
};

// ── Recording ────────────────────────────────────────────────────────

export function AudioEngine({
  ref,
  src,
  startMs,
  autoPlay,
  onStatus,
}: {
  ref: Ref<EngineHandle>;
  src: string;
  /** Where playback opens. */
  startMs: number;
  /** Start playing once loaded. Off when the shelf shows the player before
   *  anyone pressed play. */
  autoPlay: boolean;
  onStatus: (status: EngineStatus) => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  /** A seek asked for before the metadata arrived. */
  const pending = useRef<{ ms: number; play: boolean } | null>({ ms: startMs, play: autoPlay });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const report = useCallback(() => {
    const el = audio.current;
    if (!el) return;
    onStatus({
      positionMs: el.currentTime * 1000,
      durationMs: Number.isFinite(el.duration) ? el.duration * 1000 : null,
      playing: !el.paused,
      busy,
      error,
    });
  }, [onStatus, busy, error]);

  useEffect(report, [report]);

  const apply = useCallback((ms: number, play: boolean) => {
    const el = audio.current;
    if (!el) return;
    if (el.readyState < 1) {
      pending.current = { ms, play };
      return;
    }
    el.currentTime = Math.max(0, ms / 1000);
    if (play) {
      void el.play().catch(() => {
        /* autoplay refused — the play button is right there */
      });
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      play: () => void audio.current?.play().catch(() => {}),
      pause: () => audio.current?.pause(),
      seek: (ms, andPlay = false) => apply(ms, andPlay || !(audio.current?.paused ?? true)),
    }),
    [apply]
  );

  return (
    <audio
      ref={audio}
      src={src}
      preload="metadata"
      aria-hidden="true"
      className="hidden"
      onLoadedMetadata={() => {
        const want = pending.current;
        pending.current = null;
        if (want) apply(want.ms, want.play);
        report();
      }}
      onTimeUpdate={report}
      onPlay={report}
      onPause={report}
      onDurationChange={report}
      onWaiting={() => setBusy(true)}
      onPlaying={() => setBusy(false)}
      onError={() => setError("The recording could not be played.")}
    />
  );
}

// ── YouTube ──────────────────────────────────────────────────────────

const YOUTUBE_ORIGIN = "https://www.youtube-nocookie.com";

/**
 * Driven over YouTube's postMessage protocol (the one its IFrame API script
 * speaks) rather than by loading that script: the CSP allows the
 * youtube-nocookie frame already, and a third-party script in the minutes
 * editor is a bigger door than this needs. After "listening", the player
 * posts `infoDelivery` messages carrying `currentTime`, `duration` and
 * `playerState` (1 playing, 2 paused, 3 buffering, 0 ended).
 *
 * The frame is shown, never hidden: YouTube's embed terms require a visible
 * player, so the dock carries the video rather than playing its sound alone.
 */
export function YouTubeEngine({
  ref,
  videoId,
  startMs,
  autoPlay,
  onStatus,
}: {
  ref: Ref<EngineHandle>;
  videoId: string;
  startMs: number;
  /** Start playing once loaded. Off when the shelf shows the player before
   *  anyone pressed play — the frame is out of sight then, and must stay
   *  silent. */
  autoPlay: boolean;
  onStatus: (status: EngineStatus) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const heard = useRef(false);
  const status = useRef<EngineStatus>({ ...IDLE_STATUS });
  /** Whether the video has ever played. Until it has, YouTube's seekTo
   *  STARTS playback rather than moving a paused one, so a seek is held
   *  here and sent with the next play instead. */
  const started = useRef(false);
  const heldSeek = useRef<number | null>(null);
  // Built once: the frame must not reload when the shelf moves to another
  // entry — that is a seek.
  const [src] = useState(
    () =>
      `${YOUTUBE_ORIGIN}/embed/${encodeURIComponent(videoId)}?enablejsapi=1&rel=0&playsinline=1&autoplay=${autoPlay ? 1 : 0}` +
      `&start=${Math.floor(startMs / 1000)}&origin=${encodeURIComponent(window.location.origin)}`
  );

  const post = useCallback((message: object) => {
    frame.current?.contentWindow?.postMessage(JSON.stringify(message), YOUTUBE_ORIGIN);
  }, []);
  const command = useCallback((func: string, args: unknown[] = []) => post({ event: "command", func, args }), [post]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== YOUTUBE_ORIGIN || e.source !== frame.current?.contentWindow) return;
      let data: { info?: { currentTime?: unknown; duration?: unknown; playerState?: unknown } } | null = null;
      try {
        data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      heard.current = true;
      const info = data?.info;
      if (!info) return;
      const next = { ...status.current };
      if (typeof info.currentTime === "number" && Number.isFinite(info.currentTime)) next.positionMs = info.currentTime * 1000;
      if (typeof info.duration === "number" && info.duration > 0) next.durationMs = info.duration * 1000;
      if (typeof info.playerState === "number") {
        if (info.playerState === 1 || info.playerState === 2 || info.playerState === 3) started.current = true;
        next.playing = info.playerState === 1 || info.playerState === 3;
        next.busy = info.playerState === 3;
      }
      status.current = next;
      onStatus(next);
    };
    window.addEventListener("message", onMessage);
    // Ask until the player answers; it may not be ready on the first try.
    const timer = window.setInterval(() => {
      if (heard.current) return window.clearInterval(timer);
      post({ event: "listening", id: "boarddrive-shelf", channel: "widget" });
    }, 500);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(timer);
    };
  }, [post, onStatus]);

  useImperativeHandle(
    ref,
    () => ({
      play: () => {
        if (heldSeek.current !== null) {
          command("seekTo", [heldSeek.current / 1000, true]);
          heldSeek.current = null;
        }
        command("playVideo");
      },
      pause: () => command("pauseVideo"),
      seek: (ms, andPlay = false) => {
        const at = Math.max(0, ms);
        if (!started.current && !andPlay) {
          heldSeek.current = at;
          return;
        }
        heldSeek.current = null;
        command("seekTo", [at / 1000, true]);
        if (andPlay) command("playVideo");
      },
    }),
    [command]
  );

  return (
    <div className="aspect-video w-full overflow-hidden rounded-md bg-black">
      <iframe
        ref={frame}
        src={src}
        title="Meeting video"
        className="h-full w-full"
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        onLoad={() => post({ event: "listening", id: "boarddrive-shelf", channel: "widget" })}
      />
    </div>
  );
}

// ── Read aloud ───────────────────────────────────────────────────────

/** Lines fetched per request — the speech route's own cap. */
const SPEECH_BATCH = 6;
/** Fetch the next batch when this many fetched lines are left to play. */
const SPEECH_PREFETCH_AT = 2;

/**
 * Reads lines aloud one at a time, fetching clips a few lines ahead. Its
 * position is the start of the line being read, so the shelf's highlight is
 * exact. A seek lands on the line that contains that moment.
 */
export function SpeechEngine({
  ref,
  lines,
  startMs,
  autoPlay,
  fetchClips,
  onStatus,
}: {
  ref: Ref<EngineHandle>;
  lines: TranscriptLine[];
  startMs: number;
  /** Start reading once lines arrive. Off when the shelf shows the player
   *  before anyone pressed play — reading costs AI requests. */
  autoPlay: boolean;
  /** Base64 MP3 per requested line start, for the shelf's current range. */
  fetchClips: (lineStartMs: number[]) => Promise<Map<number, string>>;
  onStatus: (status: EngineStatus) => void;
}) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const clips = useRef(new Map<number, string>());
  const inFlight = useRef(new Map<number, Promise<void>>());
  // Refs, not deps: the shelf widens its range while the voice is reading,
  // which changes both, and a loop already running must see the new ones.
  const linesRef = useRef(lines);
  const fetchRef = useRef(fetchClips);
  const index = useRef<number | null>(null);
  /** Bumped by every play/pause/seek; a loop holding an older token stops. */
  const run = useRef(0);
  const [state, setState] = useState<{ playing: boolean; busy: boolean; error: string | null; at: number | null }>({
    playing: false,
    busy: false,
    error: null,
    at: null,
  });

  useEffect(() => {
    linesRef.current = lines;
    fetchRef.current = fetchClips;
  }, [lines, fetchClips]);

  useEffect(() => {
    onStatus({
      positionMs: state.at,
      durationMs: null,
      playing: state.playing,
      busy: state.busy,
      error: state.error,
    });
  }, [state, onStatus]);

  /** Fetch the clips for lines[from…from+BATCH) not already held. */
  const ensure = useCallback((from: number): Promise<void> => {
    const batch = linesRef.current
      .slice(from, from + SPEECH_BATCH)
      .map((l) => l.startMs)
      .filter((ms) => !clips.current.has(ms) && !inFlight.current.has(ms));
    if (batch.length === 0) {
      const first = linesRef.current[from];
      return (first && inFlight.current.get(first.startMs)) ?? Promise.resolve();
    }
    const request = fetchRef.current(batch).then((got) => {
      for (const [ms, b64] of got) clips.current.set(ms, b64);
    });
    const tracked = request.finally(() => {
      for (const ms of batch) inFlight.current.delete(ms);
    });
    for (const ms of batch) inFlight.current.set(ms, tracked);
    return tracked;
  }, []);

  const stop = useCallback(() => {
    run.current += 1;
    audio.current?.pause();
    setState((s) => ({ ...s, playing: false, busy: false }));
  }, []);

  const playFrom = useCallback(
    async (start: number) => {
      const token = ++run.current;
      audio.current?.pause();
      let i = start;
      while (token === run.current) {
        const line = linesRef.current[i];
        if (!line) {
          setState((s) => ({ ...s, playing: false, busy: false }));
          return;
        }
        index.current = i;
        if (!clips.current.has(line.startMs)) {
          setState((s) => ({ ...s, busy: true, playing: true, error: null, at: line.startMs }));
          try {
            await ensure(i);
          } catch (err) {
            if (token !== run.current) return;
            setState((s) => ({
              ...s,
              playing: false,
              busy: false,
              error: err instanceof Error ? err.message : "The voice could not read this part.",
            }));
            return;
          }
          if (token !== run.current) return;
        }
        const b64 = clips.current.get(line.startMs);
        if (!b64) {
          // The route did not return this line (the range moved under it); skip.
          i += 1;
          continue;
        }
        const ahead = linesRef.current
          .slice(i + 1, i + 2 + SPEECH_PREFETCH_AT)
          .filter((l) => clips.current.has(l.startMs)).length;
        if (ahead <= SPEECH_PREFETCH_AT) void ensure(i + 1).catch(() => {});

        setState({ playing: true, busy: false, error: null, at: line.startMs });
        const el = (audio.current ??= new Audio());
        el.src = `data:audio/mpeg;base64,${b64}`;
        const finished = await new Promise<boolean>((resolve) => {
          el.onended = () => resolve(true);
          el.onerror = () => resolve(false);
          // A clip reaching its end fires `pause` just before `ended`; only a
          // pause mid-clip stops the reading.
          el.onpause = () => {
            if (!el.ended) resolve(false);
          };
          void el.play().catch(() => resolve(false));
        });
        if (token !== run.current) return;
        if (!finished) {
          setState((s) => ({ ...s, playing: false, busy: false }));
          return;
        }
        i += 1;
      }
    },
    [ensure]
  );

  /** The line containing `ms`: the last one that has started by then. */
  const lineAt = useCallback((ms: number) => {
    let found = 0;
    linesRef.current.forEach((l, i) => {
      if (l.startMs <= ms) found = i;
    });
    return found;
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      play: () => void playFrom(index.current ?? lineAt(startMs)),
      pause: stop,
      seek: (ms, andPlay = false) => {
        const i = lineAt(ms);
        index.current = i;
        if (andPlay || state.playing) void playFrom(i);
        else setState((s) => ({ ...s, at: linesRef.current[i]?.startMs ?? null }));
      },
    }),
    [playFrom, stop, startMs, state.playing, lineAt]
  );

  // Asked to play on open: start reading once lines are here.
  const started = useRef(false);
  useEffect(() => {
    if (!autoPlay || started.current || lines.length === 0) return;
    started.current = true;
    void playFrom(lineAt(startMs));
  }, [autoPlay, lines.length, playFrom, lineAt, startMs]);

  // Leaving stops the voice.
  useEffect(
    () => () => {
      run.current += 1;
      audio.current?.pause();
    },
    []
  );

  return null;
}
