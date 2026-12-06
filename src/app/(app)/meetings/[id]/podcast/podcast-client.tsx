"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Check,
  Loader2,
  Mic,
  Plus,
  RefreshCw,
  Repeat,
  Trash2,
  Volume2,
} from "lucide-react";
import BoardDriveFeedLoader from "@/components/boarddrive-feed-loader";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useAsyncAction } from "@/lib/use-async-action";
import type { TourStep } from "@/components/guided-tour";
import {
  estimateDurationMinutes,
  type PodcastJob,
  type PodcastJobStatus,
  type PodcastLine,
  type PodcastScript,
  type PodcastSpeaker,
} from "@/lib/podcast-types";

// Dormant until a "start-tour" event, so it has no business in the chunk that
// paints the page. framer-motion is why it is heavy.
const GuidedTour = dynamic(() => import("@/components/guided-tour"), { ssr: false });

interface PodcastClientProps {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  prefix: string;
  initialScript: PodcastScript | null;
  initialHasAudio: boolean;
  initialScriptJob: PodcastJob | null;
  initialAudioJob: PodcastJob | null;
}

/** Local row identity — lets React keep textarea focus across edits/reorders. */
interface EditableLine extends PodcastLine {
  key: string;
}

const PODCAST_TOUR_STEPS: TourStep[] = [
  {
    // Two buttons carry this target: Generate in the empty state, Regenerate
    // once a script exists. Only one is ever on the page.
    target: "podcast-generate-script",
    title: "Generate a script",
    description:
      "Alex and Jordan turn the open-session agenda into a two-host script. Edit, add or delete turns, then click Save script. Fixing a line here is easier than re-recording.",
    placement: "bottom",
  },
  {
    target: "podcast-generate-audio",
    title: "Generate audio",
    description:
      "Save your script, then turn it into audio. It takes a minute or two for long scripts, and it's safe to leave. The board hears it only after you switch it on in Tools → Board Tools.",
    placement: "top",
  },
];

let keyCounter = 0;
function nextKey(): string {
  keyCounter += 1;
  return `line-${keyCounter}`;
}

function toEditable(lines: PodcastLine[]): EditableLine[] {
  return lines.map((l) => ({ ...l, key: nextKey() }));
}

function isInFlight(status: PodcastJobStatus | null): boolean {
  return status === "PENDING" || status === "PROCESSING";
}

function formatMeetingDate(dateStr: string): string {
  // DB dates are YYYY-MM-DD — anchor to local midnight to avoid UTC drift.
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function formatTimestamp(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Textarea that grows to fit its content — the turns vary from 1 to 6 lines. */
function AutoTextarea({
  value,
  onChange,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  ariaLabel: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  return (
    <Textarea
      ref={ref}
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      rows={2}
      className="resize-none overflow-hidden leading-relaxed"
    />
  );
}

export default function PodcastClient({
  meetingId,
  meetingTitle,
  meetingDate,
  prefix,
  initialScript,
  initialHasAudio,
  initialScriptJob,
  initialAudioJob,
}: PodcastClientProps) {
  const router = useRouter();

  const [lines, setLines] = useState<EditableLine[]>(
    initialScript ? toEditable(initialScript.lines) : []
  );
  const [meta, setMeta] = useState<{ generatedAt: string; editedAt: string | null } | null>(
    initialScript
      ? { generatedAt: initialScript.generatedAt, editedAt: initialScript.editedAt }
      : null
  );
  // Generation is a durable background workflow (see the podcast-script and
  // podcast-audio API routes) — it keeps running even if this tab is closed.
  // These job statuses drive the UI; polling below is just for progress display.
  const [scriptJobStatus, setScriptJobStatus] = useState<PodcastJobStatus | null>(
    initialScriptJob?.status ?? null
  );
  const [audioJobStatus, setAudioJobStatus] = useState<PodcastJobStatus | null>(
    initialAudioJob?.status ?? null
  );
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(
    initialScriptJob?.status === "FAILED" ? initialScriptJob.errorMessage : null
  );
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [hasAudio, setHasAudio] = useState(initialHasAudio);
  const [audioError, setAudioError] = useState<string | null>(
    initialAudioJob?.status === "FAILED" ? initialAudioJob.errorMessage : null
  );
  const [audioNonce, setAudioNonce] = useState(0);

  const hasScript = lines.length > 0;
  const generating = isInFlight(scriptJobStatus);
  const generatingAudio = isInFlight(audioJobStatus);

  // Warn before losing unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const generate = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/podcast-script`, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? `Generation failed (${res.status})`);
        return;
      }
      setScriptJobStatus("PENDING");
    } catch {
      setError("Could not reach the server. Please try again.");
    }
  }, [meetingId, prefix]);

  // The POST that starts a job is the part with no feedback: the job only shows
  // as PENDING once the response is back, and until then the button stayed
  // live — a second click queued a second paid AI job. `run` refuses that
  // second click and `pending` covers the gap.
  const scriptRun = useAsyncAction(generate);

  // Poll for script generation progress while a job is in flight — including
  // one already running when this page loaded (e.g. the tab was closed and
  // reopened mid-generation).
  useEffect(() => {
    if (!isInFlight(scriptJobStatus)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      if (cancelled) return;
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/podcast-script`);
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setError(body.error ?? "Could not check generation status.");
          setScriptJobStatus("FAILED");
          return;
        }
        const job = body.job as { status: PodcastJobStatus; errorMessage: string | null } | null;
        if (job?.status === "COMPLETED") {
          const script: PodcastScript | null = body.script;
          if (script) {
            setLines(toEditable(script.lines));
            setMeta({ generatedAt: script.generatedAt, editedAt: script.editedAt });
          }
          setDirty(false);
          setSavedAt(null);
          setScriptJobStatus("COMPLETED");
          return;
        }
        if (job?.status === "FAILED") {
          setError(job.errorMessage ?? "Could not generate a podcast script. Please try again.");
          setScriptJobStatus("FAILED");
          return;
        }
        timer = setTimeout(poll, 3000);
      } catch {
        if (!cancelled) timer = setTimeout(poll, 4000);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [scriptJobStatus, meetingId, prefix]);

  const save = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/podcast-script`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lines: lines.map(({ speaker, text }) => ({ speaker, text })),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? `Save failed (${res.status})`);
        return;
      }
      const script: PodcastScript = body.script;
      setMeta({ generatedAt: script.generatedAt, editedAt: script.editedAt });
      setDirty(false);
      setSavedAt(script.editedAt);
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }, [lines, meetingId, prefix]);

  const generateAudio = useCallback(async () => {
    setAudioError(null);
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/podcast-audio`, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAudioError(body.error ?? `Audio generation failed (${res.status})`);
        return;
      }
      setAudioJobStatus("PENDING");
    } catch {
      setAudioError("Could not reach the server. Please try again.");
    }
  }, [meetingId, prefix]);

  const audioRun = useAsyncAction(generateAudio);
  const scriptBusy = generating || scriptRun.pending;
  const audioBusy = generatingAudio || audioRun.pending;

  // Poll for audio generation progress while a job is in flight — including
  // one already running when this page loaded.
  useEffect(() => {
    if (!isInFlight(audioJobStatus)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      if (cancelled) return;
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/podcast-audio/status`);
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setAudioError(body.error ?? "Could not check audio generation status.");
          setAudioJobStatus("FAILED");
          return;
        }
        const job = body.job as { status: PodcastJobStatus; errorMessage: string | null } | null;
        if (job?.status === "COMPLETED") {
          setHasAudio(true);
          setAudioNonce((n) => n + 1);
          setAudioJobStatus("COMPLETED");
          return;
        }
        if (job?.status === "FAILED") {
          setAudioError(job.errorMessage ?? "Could not generate audio. Please try again.");
          setAudioJobStatus("FAILED");
          return;
        }
        timer = setTimeout(poll, 3000);
      } catch {
        if (!cancelled) timer = setTimeout(poll, 4000);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [audioJobStatus, meetingId, prefix]);

  const updateLine = (key: string, patch: Partial<PodcastLine>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setDirty(true);
    setSavedAt(null);
  };

  const toggleSpeaker = (key: string, current: PodcastSpeaker) =>
    updateLine(key, { speaker: current === "Alex" ? "Jordan" : "Alex" });

  const deleteLine = (key: string) => {
    setLines((prev) => prev.filter((l) => l.key !== key));
    setDirty(true);
    setSavedAt(null);
  };

  const addLineAfter = (key: string) => {
    setLines((prev) => {
      const idx = prev.findIndex((l) => l.key === key);
      if (idx === -1) return prev;
      // Alternate speakers — the hosts trade turns.
      const speaker: PodcastSpeaker = prev[idx].speaker === "Alex" ? "Jordan" : "Alex";
      const next = [...prev];
      next.splice(idx + 1, 0, { key: nextKey(), speaker, text: "" });
      return next;
    });
    setDirty(true);
    setSavedAt(null);
  };

  const durationMin = estimateDurationMinutes(lines);

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
      {/* Header */}
      <div className="mb-6">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-3 mb-3"
          onClick={() => {
            // router.push never fires `beforeunload`, so the guard above does
            // not cover this button.
            if (
              dirty &&
              !window.confirm("You have unsaved script edits. If you leave now they will be lost. Leave anyway?")
            ) {
              return;
            }
            router.push(`${prefix}/meetings/${meetingId}/edit`);
          }}
        >
          <ArrowLeft className="size-4" />
          Back to agenda
        </Button>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl font-semibold text-foreground">
              <Mic className="size-6 shrink-0 text-primary-700" strokeWidth={1.75} />
              Podcast Briefing
            </h1>
            <p className="mt-1 truncate text-sm text-muted-foreground">
              {meetingTitle} · {formatMeetingDate(meetingDate)}
            </p>
            {hasScript && (
              <p className="mt-1 text-xs text-muted-foreground">
                {lines.length} {lines.length === 1 ? "turn" : "turns"} · about {durationMin} min
                {meta?.generatedAt && ` · generated ${formatTimestamp(meta.generatedAt)}`}
                {meta?.editedAt && ` · edited ${formatTimestamp(meta.editedAt)}`}
              </p>
            )}
          </div>

          {hasScript && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void scriptRun.run()}
                disabled={scriptBusy || saving}
                loading={scriptBusy}
                data-tour="podcast-generate-script"
              >
                {!scriptBusy && <RefreshCw className="size-4" />}
                Regenerate
              </Button>
              <Button size="sm" onClick={save} disabled={saving || generating || !dirty}>
                {saving ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : savedAt && !dirty ? (
                  <Check className="size-4" />
                ) : null}
                {saving ? "Saving…" : savedAt && !dirty ? "Saved" : "Save script"}
              </Button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-6 rounded-lg border border-danger bg-danger-bg px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {/* Generating */}
      {generating && !hasScript && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-card px-6 py-16 text-center">
          <BoardDriveFeedLoader size={56} className="text-primary-700" />
          <p className="mt-4 text-sm font-medium text-foreground">Writing the briefing script…</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            Alex and Jordan are working through the agenda. This usually takes a minute or two —
            feel free to close this tab or navigate away; generation continues in the background
            and you can check back here anytime.
          </p>
        </div>
      )}

      {/* Empty state */}
      {!generating && !hasScript && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-card px-6 py-16 text-center">
          <Mic className="size-8 text-muted-foreground" strokeWidth={1.5} />
          <p className="mt-4 text-sm font-medium text-foreground">No script yet</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            Generate a two-host audio briefing from this agenda, then review and edit it before
            board members hear it.
          </p>
          <Button
            data-tour="podcast-generate-script"
            className="mt-5"
            onClick={() => void scriptRun.run()}
            loading={scriptRun.pending}
          >
            {!scriptRun.pending && <Mic className="size-4" />}
            Generate script
          </Button>
        </div>
      )}

      {/* Script */}
      {hasScript && (
        <>
          <div className="space-y-3">
            {lines.map((line) => (
              <div
                key={line.key}
                className="rounded-xl border border-border bg-card p-3 sm:p-4"
              >
                <div className="flex items-center justify-between gap-2 pb-2">
                  <button
                    type="button"
                    onClick={() => toggleSpeaker(line.key, line.speaker)}
                    title="Switch speaker"
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold uppercase tracking-wider transition-colors",
                      line.speaker === "Alex"
                        ? "bg-primary-200 text-primary-900 hover:bg-primary-300"
                        : "bg-surface-warm text-text-secondary hover:bg-surface-low"
                    )}
                  >
                    <Repeat className="size-3" />
                    {line.speaker}
                  </button>

                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      title="Add a turn below"
                      onClick={() => addLineAfter(line.key)}
                    >
                      <Plus className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 hover:text-danger"
                      title="Delete this turn"
                      onClick={() => deleteLine(line.key)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>

                <AutoTextarea
                  ariaLabel={`${line.speaker} dialogue`}
                  value={line.text}
                  onChange={(text) => updateLine(line.key, { text })}
                />
              </div>
            ))}
          </div>

          {/* Footer actions */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
            <div
              className="inline-flex items-center gap-2"
              title={dirty ? "Save your script before generating audio." : undefined}
            >
              <Button
                data-tour="podcast-generate-audio"
                variant="outline"
                onClick={() => void audioRun.run()}
                disabled={audioBusy || generating || saving || dirty || !hasScript}
                loading={audioBusy}
              >
                {!audioBusy && <Volume2 className="size-4" />}
                {generatingAudio
                  ? "Generating audio…"
                  : hasAudio
                    ? "Regenerate audio"
                    : "Generate audio"}
              </Button>
            </div>

            <div className="flex items-center gap-3">
              {dirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
              <Button onClick={save} disabled={saving || generating || !dirty}>
                {saving ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : savedAt && !dirty ? (
                  <Check className="size-4" />
                ) : null}
                {saving ? "Saving…" : savedAt && !dirty ? "Saved" : "Save script"}
              </Button>
            </div>
          </div>

          {audioError && (
            <div className="mt-3 rounded-lg border border-danger bg-danger-bg px-4 py-3 text-sm text-danger">
              {audioError}
            </div>
          )}

          {generatingAudio && (
            <p className="mt-3 text-sm text-muted-foreground">
              Synthesizing voices for {lines.length} {lines.length === 1 ? "turn" : "turns"}. This
              can take a minute or two for longer scripts — it&apos;s safe to close this tab or
              navigate away; generation continues in the background.
            </p>
          )}

          {hasAudio && !generatingAudio && (
            <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3 sm:p-4">
              <audio
                key={audioNonce}
                controls
                preload="none"
                className="min-w-0 flex-1"
                src={`${prefix}/api/meetings/${meetingId}/podcast-audio`}
              >
                Your browser does not support audio playback.
              </audio>
              <a
                href={`${prefix}/api/meetings/${meetingId}/podcast-audio`}
                download={`${meetingDate}-${meetingTitle}-podcast.mp3`}
                className="text-sm font-medium text-primary-700 hover:underline"
              >
                Download
              </a>
            </div>
          )}
        </>
      )}
      <GuidedTour tourId="podcast" steps={PODCAST_TOUR_STEPS} eventName="start-tour" />
    </div>
  );
}
