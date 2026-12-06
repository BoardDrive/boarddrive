"use client";

/**
 * The meeting player docked at the foot of the Minute Maker shelf.
 *
 * It follows the entry the secretary is on: paused, it sits at the part of
 * the meeting that entry was written from (src/lib/minutes-source-window.ts),
 * so Play always starts where she is looking. Playing, it never moves on its
 * own — she is often typing into another entry while she listens — and offers
 * "Jump to <entry>" instead. It sits in the shelf rather than over the page,
 * so she keeps typing in the draft beside it.
 *
 * Whatever the run came from, the controls are the same — play/pause, back
 * and forward ten seconds, a seek bar — and the line being heard shows above
 * them. The engine underneath differs (transcript-player.tsx): the uploaded or
 * Drive recording, the YouTube video (shown, as YouTube requires), or, with no
 * recording to play, a cloud voice reading the transcript.
 *
 * "Transcript" expands the dock over the shelf: the lines for this span,
 * highlighted as they play, click one to jump there; skipping outside the
 * loaded lines widens the span to follow. For YouTube it also holds the timing fix — a livestream's captions
 * often run early against the video, and pressing "Hearing this" on the line
 * being spoken lines them up, saved for the whole run.
 *
 * SUPERUSER-only, like the routes it calls: the transcript and recording are
 * everything the room said, closed session included.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ChevronUp,
  Loader2,
  Pause,
  Play,
  Timer,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAsyncAction } from "@/lib/use-async-action";
import {
  activeLineStart,
  entryStartMs,
  formatClock,
  formatClockRange,
  formatOffset,
  videoOffsetFor,
  type SourceWindow,
  type TranscriptLine,
  type TranscriptPlayback,
} from "@/lib/minutes-source-window";
import {
  AudioEngine,
  IDLE_STATUS,
  SpeechEngine,
  YouTubeEngine,
  type EngineHandle,
  type EngineStatus,
} from "./transcript-player";

/** The long skip (double arrows); the short one is SKIP_MS. */
const LONG_SKIP_MS = 2 * 60_000;
/** Playback this close to the loaded span's end loads the next stretch. */
const AUTO_EXTEND_LEAD_MS = 15_000;
const AUTO_EXTEND_MS = 5 * 60_000;
const SKIP_MS = 10_000;

/**
 * Run `fn` once the frame just opened has been painted. YouTube's player can
 * refuse to start while it is not visible, and a play command sent in the
 * same render that opens the video arrived while the frame was still clipped
 * to nothing — it opened, failed to play, and closed again. Two animation
 * frames: one for the layout, one for the paint.
 */
function whenOnScreen(fn: () => void) {
  requestAnimationFrame(() => requestAnimationFrame(fn));
}

/** Said only when the span is wider than the entry itself. */
const PRECISION_NOTE: Partial<Record<SourceWindow["precision"], string>> = {
  section:
    "This item wasn't placed on its own, so this is the span of its whole section. The discussion is somewhere inside it.",
  neighbour:
    "This section wasn't found in the recording on its own, so this is the span of the nearest section it was read from.",
};

const SPEECH_NOTE: Record<Extract<TranscriptPlayback, { kind: "speech" }>["reason"], string> = {
  "no-recording": "No recording for this run: a synthetic voice reads the transcript.",
  "recording-expired": "The recording was deleted after 90 days: a synthetic voice reads the transcript.",
  "youtube-not-enabled": "This run came from a YouTube link: a synthetic voice reads the transcript.",
};

interface LinesResponse {
  transcript: { id: string; source: string; durationSeconds: number | null; timed: boolean };
  lines: TranscriptLine[];
  youtubeUrl: string | null;
  playback: TranscriptPlayback;
  /** Video time = transcript time + this. See /transcript/sync. */
  videoOffsetMs: number;
}

/** Where the player should be. `n` changes on every move; `play` says
 *  whether the move should start playback or only position it. */
export interface ShelfListenTarget {
  /** Identifies the entry's window, to tell a move from a re-render. */
  key: string;
  title: string;
  window: SourceWindow;
  n: number;
  play: boolean;
  /** The whole recording rather than one entry's part of it: no span to
   *  show, and nothing to say about how closely it fits. */
  whole?: boolean;
}

export default function ShelfPlayer({
  meetingId,
  transcriptId,
  prefix,
  target,
  expanded,
  onExpandedChange,
  onClose,
  onPlayingChange,
  jumpTo,
  onJump,
  side = false,
  floating = false,
  recordingId,
  onChangeRecording,
}: {
  meetingId: string;
  transcriptId: string;
  /** "/{slug}" or "" — the tenant URL prefix. */
  prefix: string;
  target: ShelfListenTarget;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onClose: () => void;
  /** Whether sound is playing, so the shelf knows whether it may move it. */
  onPlayingChange?: (playing: boolean) => void;
  /** The entry she has moved to while it plays — offered as "Jump to". */
  jumpTo?: { title: string } | null;
  onJump?: () => void;
  /** In its own panel right of the page (there is room): the transcript is
   *  always open, so there is no Transcript toggle. */
  side?: boolean;
  /** On its own at the foot of the rail's column (no sheet out, no room on
   *  the right): a rounded card; its transcript opens upward to fill the
   *  column like a sheet. */
  floating?: boolean;
  /**
   * Play a recording added only to listen to (`meetingRecordings`, /recording)
   * instead of a Minute Maker run's transcript: the same controls, no
   * transcript to show. `transcriptId` is then the same id.
   */
  recordingId?: string;
  /** Replace that recording (a recording is all a district without the
   *  Minute Maker has, so the player is where it is changed). */
  onChangeRecording?: () => void;
}) {
  // The span of transcript loaded. Reset to the entry's window on every
  // "Listen" — adjusted while rendering, not in an effect, so the fetch below
  // never starts for the old span.
  const [span, setSpan] = useState({ n: target.n, fromMs: target.window.startMs, toMs: target.window.endMs });
  // YouTube's video is shown only while it plays (see `videoOpen` below);
  // every "Listen" plays, so it opens here, in the same render.
  const [videoOpen, setVideoOpen] = useState(target.play);
  if (span.n !== target.n) {
    setSpan({ n: target.n, fromMs: target.window.startMs, toMs: target.window.endMs });
    if (target.play) setVideoOpen(true);
  }

  const [data, setData] = useState<LinesResponse | null>(null);
  const spanKey = `${span.fromMs}-${span.toMs}`;
  const [settled, setSettled] = useState<{ key: string; error: string | null } | null>(null);
  const loading = settled?.key !== spanKey;
  const linesError = loading ? null : (settled?.error ?? null);

  useEffect(() => {
    const controller = new AbortController();
    const key = `${span.fromMs}-${span.toMs}`;
    const params = new URLSearchParams({
      format: "lines",
      transcriptId,
      from: String(Math.floor(span.fromMs)),
      to: String(Math.ceil(span.toMs)),
    });
    const url = recordingId
      ? `${prefix}/api/meetings/${meetingId}/recording`
      : `${prefix}/api/meetings/${meetingId}/transcript?${params}`;
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? "Could not load the transcript.");
        setData(body as LinesResponse);
        // A recording that can no longer play (an upload past its 90 days,
        // YouTube switched off) says why instead of offering a dead button.
        const blocked = recordingId
          ? ((body as { recording?: { unavailable?: string | null } | null }).recording?.unavailable ?? null)
          : null;
        setSettled({ key, error: blocked });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setSettled({ key, error: err instanceof Error ? err.message : "Could not load the transcript." });
      });
    return () => controller.abort();
  }, [prefix, meetingId, transcriptId, recordingId, span.fromMs, span.toMs]);

  const lines = useMemo(() => data?.lines ?? [], [data]);
  const playback = data?.playback ?? null;
  const transcriptDurationMs = data?.transcript.durationSeconds ? data.transcript.durationSeconds * 1000 : null;

  // ── Video timing ───────────────────────────────────────────────────
  const [offsetOverride, setOffsetOverride] = useState<number | null>(null);
  const offset = playback?.kind === "youtube" ? (offsetOverride ?? data?.videoOffsetMs ?? 0) : 0;

  // ── Engine ─────────────────────────────────────────────────────────
  const engine = useRef<EngineHandle>(null);
  const [status, setStatus] = useState<EngineStatus>(IDLE_STATUS);
  // Read by the status handler, which must stay stable across renders.
  const live = useRef({ offset, span, transcriptDurationMs, loading, lines });
  useEffect(() => {
    live.current = { offset, span, transcriptDurationMs, loading, lines };
  });

  // Paused, the YouTube dock shrinks to the same bar a recording uses; the
  // video opens again with the next play. YouTube's embed rules require the
  // player to be visible while it plays, never while it is stopped, so it
  // closes only on a reported pause and opens BEFORE any play is asked for —
  // the sound never starts with the video out of sight.
  const wasPlaying = useRef(target.play);
  const pauseAsked = useRef(false);
  const reportedPlaying = useRef<boolean | null>(null);
  const playingChange = useRef(onPlayingChange);
  useEffect(() => {
    playingChange.current = onPlayingChange;
  });
  const onStatus = useCallback((next: EngineStatus) => {
    setStatus(next);
    // Only a pause asked for with our own Pause button closes it. A video
    // that stops by itself — the browser refusing to start it, YouTube's own
    // controls — stays open, so YouTube's play button is there to press.
    // Closing on any pause hid a video that had failed to start the moment
    // it opened.
    if (wasPlaying.current && !next.playing && !next.busy && pauseAsked.current) {
      pauseAsked.current = false;
      setVideoOpen(false);
    }
    const nowPlaying = next.playing || next.busy;
    if (nowPlaying !== reportedPlaying.current) {
      reportedPlaying.current = nowPlaying;
      playingChange.current?.(nowPlaying);
    }
    wasPlaying.current = nowPlaying;
    // Keep the transcript ahead of playback: near the end of the loaded span,
    // load the next stretch. A seek before its start pulls it back too.
    // Only while playing: a paused player's position is not a request to see
    // more — and before it has moved to its entry, a recording reports 0:00,
    // which used to stretch the span back to the start of the meeting.
    const { offset: off, span: s, transcriptDurationMs: dur, loading: busy } = live.current;
    if (next.positionMs === null || busy || !next.playing) return;
    const at = next.positionMs - off;
    if (at > s.toMs - AUTO_EXTEND_LEAD_MS && (dur === null || s.toMs < dur)) {
      setSpan((cur) => ({ ...cur, toMs: dur === null ? cur.toMs + AUTO_EXTEND_MS : Math.min(dur, cur.toMs + AUTO_EXTEND_MS) }));
    } else if (at < s.fromMs) {
      setSpan((cur) => ({ ...cur, fromMs: Math.max(0, Math.floor(at) - 30_000) }));
    }
  }, []);

  // A later "Listen" moves the same player — for YouTube, without reloading
  // the video. The first one is the engine's own start. It waits for the new
  // entry's lines: the voice reads by line, and seeking while the old span's
  // lines are still loaded read one line of the previous entry and then
  // landed mid-way into this one.
  const movedTo = useRef(target.n);
  useEffect(() => {
    if (target.n === movedTo.current || loading) return;
    movedTo.current = target.n;
    const ms = Math.max(0, entryStartMs(live.current.lines, target.window) + live.current.offset);
    if (target.play) whenOnScreen(() => engine.current?.seek(ms, true));
    else engine.current?.seek(ms, false);
  }, [target.n, target.window, target.play, loading]);

  const engineMs = status.positionMs;
  const positionMs = engineMs === null ? null : engineMs - offset;
  const activeStart = activeLineStart(lines, positionMs, playback?.kind === "speech");
  const activeLine = lines.find((l) => l.startMs === activeStart) ?? null;
  const durationMs = status.durationMs ?? (transcriptDurationMs === null ? null : transcriptDurationMs + offset);

  const fetchClips = useCallback(
    async (lineStartMs: number[]) => {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/transcript/speech`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcriptId, from: Math.floor(span.fromMs), to: Math.ceil(span.toMs), lineStartMs }),
      });
      const body = (await res.json().catch(() => null)) as
        | { clips?: { startMs: number; audio: string }[]; error?: string }
        | null;
      if (!res.ok || !body?.clips) throw new Error(body?.error ?? "The voice could not read this part.");
      return new Map(body.clips.map((c) => [c.startMs, c.audio]));
    },
    [prefix, meetingId, transcriptId, span.fromMs, span.toMs]
  );

  // ── Sync ("Hearing this") ──────────────────────────────────────────
  const [syncing, setSyncing] = useState(false);
  const [syncHint, setSyncHint] = useState<string | null>(null);
  const saveOffset = useAsyncAction(
    async (offsetMs: number) => {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/transcript/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcriptId, offsetMs }),
      });
      const body = (await res.json().catch(() => null)) as { videoOffsetMs?: number; error?: string } | null;
      if (!res.ok || typeof body?.videoOffsetMs !== "number") throw new Error(body?.error ?? "The timing could not be saved.");
      setOffsetOverride(body.videoOffsetMs);
      setSyncing(false);
      setSyncHint(null);
    },
    { fallbackMessage: "The timing could not be saved." }
  );
  const hearingThis = (line: TranscriptLine) => {
    if (engineMs === null || !status.playing) {
      setSyncHint("Play the video first, then press Hearing this as the line is spoken.");
      return;
    }
    const next = videoOffsetFor(line.startMs, engineMs);
    if (next === null) {
      setSyncHint("That line is hours away from the video's position — pick the one being spoken.");
      return;
    }
    void saveOffset.run(next);
  };

  // Keep the line being heard in view in the expanded list.
  const lineRefs = useRef(new Map<number, HTMLLIElement>());
  useEffect(() => {
    if (!expanded || activeStart === null) return;
    lineRefs.current.get(activeStart)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [expanded, activeStart]);

  // The first words of the entry, not the silent lead-in before them.
  const entryStart = entryStartMs(lines, target.window);
  const engineStart = Math.max(0, entryStart + offset);
  // Whether the target the engines mount with asked to play. Read once: the
  // engines take it at mount, and later moves go through `seek`.
  const [firstPlay] = useState(target.play);
  const playing = status.playing;
  // Until Play is pressed on this entry, the row names the entry (as "Jump to"
  // does); once it has played here, it shows the line being heard.
  const [playedAt, setPlayedAt] = useState<number | null>(target.play ? target.n : null);
  if (playing && playedAt !== target.n) setPlayedAt(target.n);
  const showLine = activeLine !== null && !expanded && playedAt === target.n;

  // Every skip and the seek bar go through here: a position outside the
  // loaded lines widens the span to it, so the transcript follows a paused
  // player too (playing, the status handler does this as it goes).
  const seekTo = (ms: number) => {
    const engineTo = Math.max(0, durationMs === null ? ms : Math.min(durationMs, ms));
    engine.current?.seek(engineTo);
    const at = engineTo - offset;
    setSpan((cur) => {
      if (at < cur.fromMs) return { ...cur, fromMs: Math.max(0, Math.floor(at) - 30_000) };
      if (at > cur.toMs - AUTO_EXTEND_LEAD_MS) return { ...cur, toMs: Math.ceil(at) + AUTO_EXTEND_MS };
      return cur;
    });
  };
  const timed = data?.transcript.timed ?? true;

  return (
    <section
      aria-label="Meeting player"
      className={cn(
        "flex flex-col bg-primary-900 text-white",
        side
          ? "h-full overflow-hidden rounded-2xl shadow-lg"
          : floating
            ? cn("overflow-hidden rounded-2xl shadow-lg", expanded ? "absolute inset-0" : "shrink-0")
            : expanded
              ? "absolute inset-0 z-10"
              : "shrink-0"
      )}
    >
      {/* Engines mount once the first answer says what to play, and stay
          mounted across entries and spans so playback is never cut. */}
      {playback?.kind === "youtube" && (
        // Clipped to nothing while paused rather than unmounted: the frame
        // keeps its place in the video, and reopening is instant.
        <div
          inert={!videoOpen}
          aria-hidden={!videoOpen}
          className={cn(
            "shrink-0 overflow-hidden px-3",
            // Opens at once, closes with a slide: the frame must be fully on
            // screen before a play command reaches it (see `whenOnScreen`).
            videoOpen
              ? "max-h-[60vh] pt-3"
              : "max-h-0 pt-0 transition-[max-height,padding] duration-300 ease-out motion-reduce:transition-none"
          )}
        >
          <YouTubeEngine
            ref={engine}
            videoId={playback.videoId}
            startMs={engineStart}
            autoPlay={firstPlay}
            onStatus={onStatus}
          />
        </div>
      )}
      {playback?.kind === "audio" && (
        <AudioEngine
          ref={engine}
          src={
            recordingId
              ? `${prefix}/api/meetings/${meetingId}/recording/audio?recordingId=${encodeURIComponent(recordingId)}`
              : `${prefix}/api/meetings/${meetingId}/transcript/audio?transcriptId=${encodeURIComponent(transcriptId)}`
          }
          startMs={engineStart}
          autoPlay={firstPlay}
          onStatus={onStatus}
        />
      )}
      {playback?.kind === "speech" && timed && (
        <SpeechEngine
          ref={engine}
          lines={lines}
          startMs={entryStart}
          autoPlay={firstPlay}
          fetchClips={fetchClips}
          onStatus={onStatus}
        />
      )}

      <div className="flex shrink-0 flex-col gap-2.5 px-4 pb-3 pt-3">
        <div className="flex items-start gap-2.5" aria-live="off">
          <span className="pt-0.5 font-mono text-xs text-primary-200">
            {engineMs === null ? "–:––" : formatClock(engineMs)}
          </span>
          {/* The line at the player's position, following the audio as it
              plays or seeks. With the transcript open it is already
              highlighted below, so this row is just the entry, on one line. */}
          <p
            className={cn("min-w-0 flex-1 text-sm leading-snug", expanded ? "truncate" : "line-clamp-2")}
          >
            {showLine ? activeLine.text : <span className="font-semibold">{target.title}</span>}
          </p>
        </div>

        {jumpTo && onJump && (
          <button
            type="button"
            onClick={() => {
              setVideoOpen(true);
              onJump();
            }}
            className="inline-flex h-8 items-center gap-1.5 self-start rounded-md bg-white/10 px-2.5 text-xs font-medium hover:bg-white/20"
          >
            <Play className="size-3" fill="currentColor" aria-hidden />
            <span className="max-w-[18rem] truncate">Jump to {jumpTo.title}</span>
          </button>
        )}

        <input
          type="range"
          aria-label="Position in the meeting"
          min={0}
          max={durationMs ?? 0}
          step={1000}
          value={engineMs ?? 0}
          disabled={durationMs === null || engineMs === null}
          onChange={(e) => seekTo(Number(e.target.value))}
          className="h-1.5 w-full cursor-pointer accent-[var(--primary-100)] disabled:cursor-default"
        />

        <div className="flex items-center gap-1">
          <SkipButton label="Back 2 minutes" disabled={engineMs === null} onClick={() => engineMs !== null && seekTo(engineMs - LONG_SKIP_MS)}>
            <ChevronsLeft className="size-4" aria-hidden />
          </SkipButton>
          <SkipButton label="Back 10 seconds" disabled={engineMs === null} onClick={() => engineMs !== null && seekTo(engineMs - SKIP_MS)}>
            <ChevronLeft className="size-4" aria-hidden />
          </SkipButton>
          <button
            type="button"
            aria-label={playing ? "Pause" : "Play"}
            onClick={() => {
              if (playing) {
                pauseAsked.current = true;
                return engine.current?.pause();
              }
              setVideoOpen(true);
              whenOnScreen(() => engine.current?.play());
            }}
            className="inline-flex size-11 items-center justify-center rounded-full bg-white text-primary-900 hover:bg-primary-100"
          >
            {status.busy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : playing ? (
              <Pause className="size-4" fill="currentColor" aria-hidden />
            ) : (
              <Play className="size-4 translate-x-px" fill="currentColor" aria-hidden />
            )}
          </button>
          <SkipButton label="Forward 10 seconds" disabled={engineMs === null} onClick={() => engineMs !== null && seekTo(engineMs + SKIP_MS)}>
            <ChevronRight className="size-4" aria-hidden />
          </SkipButton>
          <SkipButton label="Forward 2 minutes" disabled={engineMs === null} onClick={() => engineMs !== null && seekTo(engineMs + LONG_SKIP_MS)}>
            <ChevronsRight className="size-4" aria-hidden />
          </SkipButton>
          <span className="flex-1" />
          {!side && !recordingId && <button
            type="button"
            aria-expanded={expanded}
            onClick={() => onExpandedChange(!expanded)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/45 px-2.5 text-xs font-medium hover:bg-white/10"
          >
            {expanded ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronUp className="size-3.5" aria-hidden />}
            Transcript
          </button>}
          <button
            type="button"
            aria-label="Close player"
            onClick={onClose}
            className="inline-flex size-8 items-center justify-center rounded-md hover:bg-white/10"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>

        {recordingId && onChangeRecording && (
          <button
            type="button"
            onClick={onChangeRecording}
            className="self-start text-xs text-primary-200 underline-offset-2 hover:text-white hover:underline"
          >
            Change recording
          </button>
        )}
        {playback?.kind === "speech" && (
          <p className="text-xs text-primary-200">
            {SPEECH_NOTE[playback.reason]} Each few lines counts as one of the district&apos;s daily AI requests.
          </p>
        )}
        {(status.error || (!expanded && linesError)) && (
          <p className="text-xs text-primary-100" role="alert">
            {status.error ?? linesError}
          </p>
        )}
      </div>

      {expanded && (
        <div className="flex min-h-0 flex-1 flex-col gap-3 bg-card px-4 py-3 text-text">
          <div className="flex items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="text-sm font-semibold text-primary-900">{target.title}</p>
              <p className="text-xs text-text-muted">
                {formatClockRange({ startMs: span.fromMs + offset, endMs: span.toMs + offset })}
                {!target.whole && PRECISION_NOTE[target.window.precision] && (
                  <>. {PRECISION_NOTE[target.window.precision]}</>
                )}
                {playback?.kind === "youtube" && offset !== 0 && <> · Timing shifted {formatOffset(offset)}</>}
              </p>
            </div>
            {playback?.kind === "youtube" && !syncing && (
              <div className="flex shrink-0 items-center gap-1">
                <Button variant="outline" size="sm" onClick={() => setSyncing(true)}>
                  <Timer aria-hidden />
                  {offset === 0 ? "Fix timing" : "Redo"}
                </Button>
                {offset !== 0 && (
                  <Button variant="ghost" size="sm" loading={saveOffset.pending} onClick={() => void saveOffset.run(0)}>
                    Reset
                  </Button>
                )}
              </div>
            )}
          </div>
          {playback?.kind === "youtube" && !syncing && saveOffset.error && (
            <p className="text-xs text-danger">{saveOffset.error}</p>
          )}

          {playback?.kind === "youtube" && syncing && (
            <div className="flex items-start gap-2 rounded-md bg-primary-900 px-3 py-2 text-sm text-white" role="status">
              <Timer className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                Press <strong className="font-semibold">Hearing this</strong> on the line being spoken right now.
                {(syncHint || saveOffset.error) && (
                  <span className="mt-1 block text-primary-100">{syncHint ?? saveOffset.error}</span>
                )}
              </span>
              <button
                type="button"
                disabled={saveOffset.pending}
                onClick={() => {
                  setSyncing(false);
                  setSyncHint(null);
                  saveOffset.clearError();
                }}
                className="h-8 shrink-0 rounded-md border border-white/50 px-2.5 text-xs font-medium hover:bg-white/10"
              >
                Cancel
              </button>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-surface">
            {loading && !data ? (
              <div className="flex items-center gap-2 p-4 text-sm text-text-muted">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Loading transcript…
              </div>
            ) : linesError ? (
              <p className="p-4 text-sm text-danger" role="alert">
                {linesError}
              </p>
            ) : lines.length === 0 ? (
              <p className="p-4 text-sm text-text-muted">
                {timed ? "Nothing was transcribed in this span." : "This transcript has no timestamps, so it can't be split by item."}
              </p>
            ) : (
              <ol className={loading ? "opacity-60" : undefined} aria-busy={loading}>
                {lines.map((line) => {
                  const active = line.startMs === activeStart;
                  return (
                    <li
                      key={line.startMs}
                      ref={(el) => {
                        if (el) lineRefs.current.set(line.startMs, el);
                        else lineRefs.current.delete(line.startMs);
                      }}
                      aria-current={active ? "true" : undefined}
                      className={cn(
                        "flex items-center border-b border-border last:border-b-0",
                        // A solid edge as well as the tint: the tint alone is
                        // easy to miss while listening with eyes elsewhere.
                        active && "bg-primary-100 shadow-[inset_4px_0_0_var(--primary-700)]"
                      )}
                    >
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => {
                          setVideoOpen(true);
                          const ms = Math.max(0, line.startMs + offset);
                          whenOnScreen(() => engine.current?.seek(ms, true));
                        }}
                        className={cn(
                          "block min-w-0 flex-1 px-3 py-2 text-left disabled:cursor-default",
                          !active && "enabled:hover:bg-surface-warm"
                        )}
                        title={syncing ? undefined : `Play from ${formatClock(line.startMs + offset)}`}
                      >
                        {/* The time leads the line, inline: a column of its own
                            cost ~68px of every line in a 340px panel. */}
                        <span className={cn("text-sm leading-relaxed", active && "font-medium")}>
                          <span className="mr-1.5 font-mono text-xs font-normal text-primary-700">
                            {formatClock(line.startMs + offset)}
                          </span>
                          {line.speaker && <span className="mr-1.5 font-semibold text-text-muted">{line.speaker}:</span>}
                          {line.text}
                        </span>
                      </button>
                      {syncing && (
                        <Button
                          size="sm"
                          variant={active ? "secondary" : "outline"}
                          className="mr-2 shrink-0"
                          loading={saveOffset.pending}
                          onClick={() => hearingThis(line)}
                        >
                          Hearing this
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function SkipButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-9 items-center justify-center rounded-full hover:bg-white/10 disabled:opacity-50"
    >
      {children}
    </button>
  );
}
