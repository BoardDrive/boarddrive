"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Loader2, Mic, PenLine, Square } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  DICTATION_MAX_TRANSCRIPT_CHARS,
  DICTATION_MAX_WORDS,
  DICTATION_MIN_WORDS,
  DICTATION_WORD_PRESETS,
} from "@/lib/constants";
import {
  isLikelyLinux,
  osDictationHint,
  prepareDictation,
  startDictation,
  type DictationReadiness,
  type DictationSession,
} from "@/lib/speech/dictation";
import { useTypewriter } from "@/lib/use-typewriter";
import { stripHtml } from "@/lib/minutes-motion";

/**
 * The one way to write a Private note with AI.
 *
 * Every entry point on that field — the mic, the robot in the text toolbar,
 * and the "Generate Summary" button below it — opens this. They used to be two
 * different features that happened to write the same column; they are now one
 * feature with two sources:
 *
 *  - **Dictate**: speak the note. Chrome transcribes on-device
 *    (src/lib/speech/dictation.ts), so nothing leaves the machine while the
 *    user is talking, and the transcript lands in an editable box precisely so
 *    mis-recognitions can be fixed BEFORE anything is sent.
 *  - **This item's content**: summarize the title, description, recommended
 *    action and attachment summaries already on the item — what the old
 *    Generate button did, except the length is now the user's to choose.
 *
 * Either way the send happens only on Summarize, the route logs it, and
 * nothing is written to the item until the user presses Insert.
 */

type Source = "dictation" | "item" | "note";
type Stage = "choose" | "recording" | "review" | "summarizing" | "result";

export interface NoteAiTarget {
  meetingId: string;
  sectionId: string;
  itemId: string;
}

interface Props {
  /**
   * Hosts must mount this only while open (`{open && <Modal …/>}`), not leave
   * it mounted with `open={false}`. Unmounting is what stops the microphone
   * and drops the transcript.
   */
  open: boolean;
  onOpenChange(open: boolean): void;
  /**
   * Which source to land on. The mic opens the modal on "dictation" and the
   * robot on "item", so each button still does the obvious thing while both
   * lead to the same place — and the other source is one click away rather
   * than behind a different button. Nothing is preselected without this, which
   * leaves the first card looking chosen when it is only focused.
   */
  initialSource?: Source;
  /**
   * Resolve the item this note belongs to, creating it if it does not exist
   * yet — the composer has no row until something forces one. Called on the
   * first action that needs a server item, not on open, so a user who only
   * wants to dictate is never blocked by an unfilled title. Throw with a
   * message worth showing if the item cannot be created.
   */
  resolveTarget(): Promise<NoteAiTarget>;
  /** Runs the summarize call once a target and a length are settled. */
  onSummarize(
    target: NoteAiTarget,
    payload: { source: Source; transcript?: string; text?: string; targetWords: number }
  ): Promise<{ summary: string; html: string }>;
  /**
   * The note's current content, as stored (HTML). Feeds the "note" source and
   * decides whether that card is offered at all.
   */
  currentNoteHtml?: string;
  /**
   * Called with the approved summary's HTML when the user inserts it.
   * `replace` is true when the summary was written FROM the note — appending
   * there would leave the long version sitting above its own condensation.
   */
  onInsert(html: string, options: { replace: boolean }): void;
  /**
   * Sync the item's unsaved fields to the server before an "item" run — that
   * source is read off the stored row, so anything typed since the last save
   * would otherwise be invisible to the model. Omit where the host has already
   * pushed its edits.
   */
  syncBeforeItemRun?(target: NoteAiTarget): Promise<void>;
}

const PRESET_DEFAULT = DICTATION_WORD_PRESETS[1];

/** Same cadence the help panel and the policy library type their answers at. */
const ANSWER_TYPE_INTERVAL_MS = 16;

export default function PrivateNoteAiModal({
  open,
  onOpenChange,
  initialSource,
  resolveTarget,
  onSummarize,
  currentNoteHtml,
  onInsert,
  syncBeforeItemRun,
}: Props) {
  const [source, setSource] = useState<Source | null>(initialSource ?? null);
  const [stage, setStage] = useState<Stage>(initialSource === "item" ? "review" : "choose");
  // Null while the first probe is still running.
  const [readiness, setReadiness] = useState<DictationReadiness | null>(null);
  const [finalText, setFinalText] = useState("");
  const [interimText, setInterimText] = useState("");
  const [targetWords, setTargetWords] = useState<number>(PRESET_DEFAULT);
  const [customWords, setCustomWords] = useState("");
  const [usingCustom, setUsingCustom] = useState(false);
  const [summary, setSummary] = useState<{ summary: string; html: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sessionRef = useRef<DictationSession | null>(null);

  // Prepared on open rather than on first click, so the Dictate card can say up
  // front whether it will work — and, when a language pack has to be fetched,
  // do the fetching here once instead of stalling the first press of Record.
  useEffect(() => {
    let cancelled = false;
    // No reset here: it is null on mount already, and Try again clears it in
    // its own handler. Doing it in the effect body is a synchronous setState
    // during render-commit, which cascades a render for no benefit.
    (async () => {
      const result = await prepareDictation(undefined, (progress) => {
        if (!cancelled) setReadiness(progress);
      });
      if (cancelled) return;
      setReadiness(result);
      // Deliberately no fallback to another source any more. It existed when
      // an unsupported browser made this card a dead end; it no longer is —
      // the transcript box takes the operating system's own dictation — and
      // moving someone off the card they clicked would take away the very
      // path they need.
    })();
    return () => { cancelled = true; };
    // Runs once per open. There is no retry button any more — the card works
    // regardless, and a model that was still downloading on this open will
    // simply be ready the next time the modal is opened.
  }, []);

  // Closing must not leave the microphone live or a transcript in memory. Both
  // are handled by unmounting — see the `open` prop's contract.
  useEffect(() => {
    return () => {
      sessionRef.current?.abort();
      sessionRef.current = null;
    };
  }, []);

  const stopRecording = useCallback(() => {
    sessionRef.current?.stop();
    sessionRef.current = null;
    setInterimText("");
    setStage("review");
  }, []);

  const beginRecording = useCallback(() => {
    setError(null);
    setSummary(null);
    // Appended to, not replaced: someone who stops to think and starts again
    // is continuing the same note.
    const startingFrom = finalText;
    const session = startDictation({
      onTranscript: ({ final, interim }) => {
        setFinalText(startingFrom ? `${startingFrom.trimEnd()} ${final}` : final);
        setInterimText(interim);
      },
      onError: (message) => {
        setError(message);
        setStage("review");
      },
      onEnd: () => {
        // Chrome ends the session itself after a long silence. Land in review
        // rather than looking like recording that stopped listening.
        sessionRef.current = null;
        setInterimText("");
        setStage((s) => (s === "recording" ? "review" : s));
      },
    });
    if (!session) return;
    sessionRef.current = session;
    setStage("recording");
  }, [finalText]);

  const effectiveTarget = usingCustom ? Number(customWords) : targetWords;
  const customValid =
    !usingCustom ||
    (Number.isInteger(effectiveTarget) &&
      effectiveTarget >= DICTATION_MIN_WORDS &&
      effectiveTarget <= DICTATION_MAX_WORDS);

  const transcript = finalText.trim();
  const tooLong = transcript.length > DICTATION_MAX_TRANSCRIPT_CHARS;

  // What is already in the field, as plain text. This is the source that makes
  // the feature work everywhere: a user whose browser cannot dictate can use
  // their own operating system's dictation — Voice Access on Windows, the
  // keyboard mic on iOS, both on-device — straight into the note, and then
  // condense it here. No speech API of ours involved, so no platform to
  // support and no audio to send.
  const noteText = stripHtml(currentNoteHtml ?? "");
  const noteTooLong = noteText.length > DICTATION_MAX_TRANSCRIPT_CHARS;

  const sourceReady =
    source === "item" ||
    (source === "dictation" && transcript.length > 0 && !tooLong) ||
    (source === "note" && noteText.length > 0 && !noteTooLong);

  const canSummarize =
    customValid && stage !== "recording" && stage !== "summarizing" && sourceReady;

  const runSummarize = async () => {
    if (!source || !canSummarize) return;
    setStage("summarizing");
    setError(null);
    try {
      const target = await resolveTarget();
      if (source === "item" && syncBeforeItemRun) {
        await syncBeforeItemRun(target);
      }
      const result = await onSummarize(target, {
        source,
        ...(source === "dictation" ? { transcript } : {}),
        ...(source === "note" ? { text: noteText } : {}),
        targetWords: effectiveTarget,
      });
      setSummary(result);
      setStage("result");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not write that note.");
      setStage(source === "dictation" ? "review" : "choose");
    }
  };

  const insert = () => {
    if (!summary) return;
    // Rewriting the note replaces it; the other two sources add to it.
    onInsert(summary.html, { replace: source === "note" });
    onOpenChange(false);
  };

  const wordCount = transcript ? transcript.split(/\s+/).length : 0;

  // Typed out rather than dropped in, matching the help panel and the policy
  // library. Those two stream over SSE and this arrives in one response, but
  // useTypewriter treats a target that jumps straight to its final value as the
  // non-streaming case it was built to also cover — so the reveal reads the
  // same either way. Insert stays live throughout and inserts the whole note,
  // because waiting out an animation to accept an answer you can already read
  // would be a worse trade than the polish is worth.
  const displayedSummary = useTypewriter(summary?.summary ?? "", ANSWER_TYPE_INTERVAL_MS);

  const chooseSource = (next: Source) => {
    setSource(next);
    setError(null);
    setSummary(null);
    setStage(next === "dictation" ? "choose" : "review");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* This repo's DialogContent ships NO padding and NO gap — stock
          shadcn's `p-6 grid gap-4` was stripped so each modal can own its own
          layout (the composer and the fullscreen editors pass `p-0` and build
          their own headers). A modal like this one, which just stacks content,
          supplies the standard `p-6 flex flex-col gap-4` the confirm dialog
          and the platform-admin switch use. Leave those off and the title
          renders flush against the window edge. */}
      <DialogContent className="max-w-[100vw] md:max-w-[640px] max-h-[90dvh] overflow-y-auto p-6 flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>Write the private note with AI</DialogTitle>
          <DialogDescription>
            {source !== "dictation"
              ? "Choose what the note should be written from, and how long it should be."
              : readiness?.state === "ready"
              ? "Pressing Write note sends the text you approve to the AI model."
              : "Your device handles the speech. Pressing Write note sends the text you approve to the AI model."}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {/* ── Source ───────────────────────────────────────────────── */}
          <div>
            <span className="block mb-1.5 text-sm font-medium" style={{ color: "var(--text)" }}>
              Write it from
            </span>
            <div className="grid gap-2 sm:grid-cols-2">
              {/* Never disabled. The transcript box below is an ordinary
                  textarea, so every platform's own dictation types into it —
                  which means this card, this box and these buttons are the
                  same journey in Firefox on Windows as in Chrome. All that
                  changes is whether we drive the microphone or the operating
                  system does. */}
              <SourceCard
                active={source === "dictation"}
                icon={<Mic className="w-4 h-4" aria-hidden="true" />}
                title="Something I say"
                detail={
                  readiness === null
                    ? "Checking dictation…"
                    : readiness.state === "ready"
                    ? "Dictate a note. Your voice stays on this device."
                    : readiness.state === "downloading" && !isLikelyLinux()
                    ? "Downloading the on-device speech model…"
                    : "Speak it in using your device's own dictation."
                }
                onClick={() => chooseSource("dictation")}
              />
              <SourceCard
                active={source === "item"}
                icon={<FileText className="w-4 h-4" aria-hidden="true" />}
                title="This item's content"
                detail="Summarize the title, description, recommended action and attachment summaries."
                onClick={() => chooseSource("item")}
              />
              <SourceCard
                active={source === "note"}
                disabled={noteText.length === 0}
                icon={<PenLine className="w-4 h-4" aria-hidden="true" />}
                title="What's already in the note"
                detail={
                  noteText.length === 0
                    ? "Nothing in the note yet. Type or dictate something first."
                    : noteTooLong
                    ? "There's too much in the note to summarize. Trim it down first."
                    : "Shorten what's here — including anything you dictated with your device's own dictation."
                }
                onClick={() => chooseSource("note")}
              />
            </div>
          </div>

          {/* ── Dictation ────────────────────────────────────────────── */}
          {source === "dictation" && (
            <>
              <div className="flex items-center gap-3 flex-wrap">
                {/* The in-page recorder, where we have one. Where we do not,
                    its place is taken by the sentence telling the user to use
                    their own — same row, same rhythm, so the two browsers do
                    not read as two different features. */}
                {readiness?.state !== "ready" ? (
                  <span
                    className="text-sm"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {osDictationHint()}
                  </span>
                ) : stage === "recording" ? (
                  <Button type="button" variant="destructive" onClick={stopRecording}>
                    <Square className="w-4 h-4" aria-hidden="true" />
                    Stop
                  </Button>
                ) : (
                  <Button type="button" onClick={beginRecording} disabled={stage === "summarizing"}>
                    <Mic className="w-4 h-4" aria-hidden="true" />
                    {transcript ? "Resume dictation" : "Start dictation"}
                  </Button>
                )}
                {stage === "recording" && (
                  <span
                    className="flex items-center gap-2 text-sm"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <span
                      className="w-2 h-2 rounded-full animate-pulse"
                      style={{ background: "var(--danger, #dc2626)" }}
                      aria-hidden="true"
                    />
                    Listening…
                  </span>
                )}
                {stage !== "recording" && wordCount > 0 && (
                  <span className="text-sm" style={{ color: "var(--text-muted)" }}>
                    {wordCount.toLocaleString()} words dictated
                  </span>
                )}
              </div>

              <div>
                <label
                  htmlFor="note-ai-transcript"
                  className="block mb-1.5 text-sm font-medium"
                  style={{ color: "var(--text)" }}
                >
                  Transcript
                </label>
                <textarea
                  id="note-ai-transcript"
                  value={interimText ? `${finalText} ${interimText}` : finalText}
                  onChange={(e) => { setFinalText(e.target.value); setInterimText(""); }}
                  readOnly={stage === "recording"}
                  placeholder={
                    readiness?.state === "ready"
                      ? "Your words appear here as you speak. Fix anything the transcription got wrong before summarizing."
                      : "Dictate or type here. Fix anything the transcription got wrong before summarizing."
                  }
                  className="w-full rounded-lg px-3.5 py-2.5 leading-relaxed resize-y"
                  style={{
                    border: "1px solid var(--border)",
                    background: "var(--card)",
                    color: "var(--text)",
                    minHeight: "9rem",
                    fontSize: "0.9375rem",
                  }}
                />
                {tooLong && (
                  <p className="mt-1.5 text-sm" style={{ color: "var(--danger, #dc2626)" }}>
                    That transcript is too long to summarize. Trim it down first.
                  </p>
                )}
              </div>
            </>
          )}

          {/* ── Length ───────────────────────────────────────────────── */}
          {source && (
            <div>
              <span className="block mb-1.5 text-sm font-medium" style={{ color: "var(--text)" }}>
                Note length
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                {DICTATION_WORD_PRESETS.map((preset) => (
                  <Button
                    key={preset}
                    type="button"
                    variant={!usingCustom && targetWords === preset ? "default" : "outline"}
                    size="sm"
                    onClick={() => { setUsingCustom(false); setTargetWords(preset); }}
                  >
                    {preset} words
                  </Button>
                ))}
                <Button
                  type="button"
                  variant={usingCustom ? "default" : "outline"}
                  size="sm"
                  onClick={() => setUsingCustom(true)}
                >
                  Custom
                </Button>
                {usingCustom && (
                  <input
                    type="number"
                    min={DICTATION_MIN_WORDS}
                    max={DICTATION_MAX_WORDS}
                    value={customWords}
                    onChange={(e) => setCustomWords(e.target.value)}
                    aria-label="Custom word target"
                    className="w-24 rounded-lg px-3 py-1.5"
                    style={{
                      border: "1px solid var(--border)",
                      background: "var(--card)",
                      color: "var(--text)",
                    }}
                  />
                )}
              </div>
              {usingCustom && !customValid && (
                <p className="mt-1.5 text-sm" style={{ color: "var(--danger, #dc2626)" }}>
                  Enter a whole number between {DICTATION_MIN_WORDS} and {DICTATION_MAX_WORDS}.
                </p>
              )}
            </div>
          )}

          {/* ── Result ───────────────────────────────────────────────── */}
          {summary && stage === "result" && (
            <div>
              <span className="block mb-1.5 text-sm font-medium" style={{ color: "var(--text)" }}>
                Private note
              </span>
              <div
                className="rounded-lg px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap"
                style={{
                  border: "1px solid var(--border)",
                  background: "var(--surface-container, #f1f4f6)",
                  color: "var(--text)",
                  fontSize: "0.9375rem",
                }}
              >
                {displayedSummary}
              </div>
            </div>
          )}

          {error && (
            <p className="text-sm" style={{ color: "var(--danger, #dc2626)" }}>
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant={summary ? "outline" : "default"}
              onClick={runSummarize}
              disabled={!source || !canSummarize}
            >
              {stage === "summarizing" ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  Writing…
                </>
              ) : summary ? (
                "Write it again"
              ) : (
                "Write note"
              )}
            </Button>
            {summary && (
              <Button type="button" onClick={insert}>
                Insert into private note
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SourceCard({
  active,
  disabled = false,
  icon,
  title,
  detail,
  action,
  onClick,
}: {
  active: boolean;
  disabled?: boolean;
  icon: React.ReactNode;
  title: string;
  detail: string;
  /** Rendered under `detail`, e.g. a Try again link. Stays clickable while the
      card itself is disabled, which is the whole point of it. */
  action?: React.ReactNode;
  onClick: () => void;
}) {
  return (
    // A div, not a button: the card can carry its own action (Try again), and
    // a button inside a button is invalid HTML that browsers reflow apart.
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onClick}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); }
      }}
      className={`text-left rounded-lg px-3.5 py-3 transition-colors ${
        disabled ? "opacity-60" : "cursor-pointer"
      }`}
      style={{
        border: `1px solid ${active ? "var(--primary-600, #2563eb)" : "var(--border)"}`,
        background: active ? "var(--primary-100, #dbeafe)" : "var(--card)",
        color: "var(--text)",
      }}
    >
      <span className="flex items-center gap-2 font-medium">
        {icon}
        {title}
      </span>
      <span className="mt-1 block text-sm" style={{ color: "var(--text-muted)" }}>
        {detail}
      </span>
      {action}
    </div>
  );
}
