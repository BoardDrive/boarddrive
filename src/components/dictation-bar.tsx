"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Square } from "lucide-react";
import type { EditorDictationPhase } from "@/components/use-editor-dictation";

/**
 * What a rich-text field's toolbar turns into while it is being dictated into:
 * a red dot, a voice-level meter, a timer and Stop. Same height as the
 * toolbar it replaces (h-8), so the field below never moves.
 *
 * Every button keeps focus in the editor (`onMouseDown` preventDefault) — the
 * caret is where the words are landing, and clicking Stop must not move it.
 */
export function DictationBar({
  phase,
  error,
  onStop,
  onResume,
  onFinish,
}: {
  phase: Exclude<EditorDictationPhase, "idle">;
  error: string | null;
  onStop(): void;
  onResume(): void;
  onFinish(): void;
}) {
  return (
    <div
      className="flex h-8 min-w-0 items-center gap-2 pl-1 pr-0.5"
      role="status"
      aria-live="polite"
    >
      {phase === "preparing" && (
        <>
          <Loader2 className="w-4 h-4 shrink-0 animate-spin" style={{ color: "var(--text-muted)" }} aria-hidden="true" />
          <span className="truncate text-sm" style={{ color: "var(--text-muted)" }}>
            Getting the speech model ready…
          </span>
          <BarButton onClick={onStop}>Cancel</BarButton>
        </>
      )}

      {phase === "listening" && (
        <>
          <span
            className="w-2.5 h-2.5 shrink-0 rounded-full animate-pulse"
            style={{ background: "var(--danger, #dc2626)" }}
            aria-hidden="true"
          />
          <span className="text-sm font-medium" style={{ color: "var(--text)" }}>
            Listening
          </span>
          <MicLevel />
          <Elapsed />
          <BarButton onClick={onStop} tone="stop">
            <Square className="w-3 h-3 fill-current" aria-hidden="true" />
            Stop
          </BarButton>
        </>
      )}

      {phase === "paused" && (
        <>
          <span
            className="w-2.5 h-2.5 shrink-0 rounded-full"
            style={{ background: "var(--text-light, #9ca3af)" }}
            aria-hidden="true"
          />
          <span className="truncate text-sm" style={{ color: "var(--text-muted)" }}>
            Paused — nothing heard for a while
          </span>
          <BarButton onClick={onResume}>
            <Mic className="w-3.5 h-3.5" aria-hidden="true" />
            Resume
          </BarButton>
          <BarButton onClick={onFinish}>Done</BarButton>
        </>
      )}

      {phase === "error" && (
        <>
          <span className="min-w-0 truncate text-sm" style={{ color: "var(--danger, #dc2626)" }} title={error ?? undefined}>
            {error ?? "Dictation stopped."}
          </span>
          <BarButton onClick={onFinish}>Close</BarButton>
        </>
      )}
    </div>
  );
}

function BarButton({
  onClick,
  tone,
  children,
}: {
  onClick(): void;
  tone?: "stop";
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium transition-colors hover:bg-black/[0.06]"
      style={
        tone === "stop"
          ? { background: "var(--danger, #dc2626)", color: "white" }
          : { color: "var(--text)", border: "1px solid var(--border)", background: "var(--card)" }
      }
    >
      {children}
    </button>
  );
}

/** m:ss since this mounted — i.e. since listening started. */
function Elapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const id = window.setInterval(() => {
      setSeconds(Math.floor((Date.now() - started) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, []);
  const m = Math.floor(seconds / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return (
    <span className="text-sm tabular-nums" style={{ color: "var(--text-muted)" }}>
      {m}:{s}
    </span>
  );
}

const LEVEL_BARS = [0.55, 0.85, 1, 0.75, 0.5];

/**
 * A five-bar voice meter, so the person can see they are being heard.
 *
 * It opens its own microphone stream next to the speech engine's and reads it
 * with an AnalyserNode — local, in-page, nothing recorded or sent. If the
 * stream can't be opened the meter simply doesn't render; the dot and timer
 * still say "listening". Heights are written to the DOM directly from the
 * animation frame so the meter never re-renders React at 60fps.
 */
function MicLevel() {
  const barsRef = useRef<(HTMLSpanElement | null)[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.6;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        let level = 0;
        const tick = () => {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128;
            sum += v * v;
          }
          // Speech RMS sits around 0.02–0.2; stretch that across the bar.
          const rms = Math.sqrt(sum / data.length);
          const target = Math.min(1, rms * 6);
          level = target > level ? target : level * 0.85 + target * 0.15;
          barsRef.current.forEach((bar, i) => {
            if (bar) bar.style.transform = `scaleY(${0.2 + 0.8 * level * LEVEL_BARS[i]})`;
          });
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
    };
  }, []);

  if (failed) return null;
  return (
    <span className="flex h-4 items-center gap-[3px]" aria-hidden="true">
      {LEVEL_BARS.map((_, i) => (
        <span
          key={i}
          ref={(el) => { barsRef.current[i] = el; }}
          className="block h-4 w-[3px] origin-center rounded-full transition-transform duration-75"
          style={{ background: "var(--danger, #dc2626)", transform: "scaleY(0.2)" }}
        />
      ))}
    </span>
  );
}
