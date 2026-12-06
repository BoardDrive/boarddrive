"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Loader2, Mic, Play, Square, SquareArrowRight, X } from "lucide-react";
import { spotlightTarget } from "@/lib/help-context";
import { HelpVideoDialog } from "@/components/help-video-dialog";
import { cn } from "@/lib/utils";
import { COMMAND_UTTERANCE_MAX_CHARS } from "@/lib/constants";
import { composeDictatedText } from "@/lib/speech/draft";
import { useDictation } from "@/lib/speech/use-dictation";
import { useRole } from "@/lib/role-context";
import { useLeftDock } from "@/lib/left-dock-context";
import { leftDockSheetClearance, useLeftDockPush } from "@/lib/use-left-dock-push";
import { useNavRoom } from "@/lib/use-nav-room";
import {
  useCommandPanel,
  COMMAND_PANEL_WIDTH,
  type CommandTurn,
} from "@/lib/command-context";
import { commandsForRole } from "@/lib/commands/registry";
import {
  confirmLabelFor,
  planRows,
  skippedRowKeys,
  stepsForSelection,
} from "@/lib/commands/selection";
import type {
  ChoiceOption,
  CommandProposal,
  CommandRunMeta,
  ParsedCommand,
  PlanStep,
  ResolvedArgs,
} from "@/lib/commands/types";
import { AiRunMeta } from "@/components/ai-run-meta";
import type { Role } from "@/lib/types";

/** Paths where the panel never mounts — mirrors the help panel's exclusions.
 *  Nothing here has an agenda to act on. */
const HIDDEN_PREFIXES = ["/platform", "/login", "/auth"];
const HIDDEN_CONTAINS = ["/quality-review"];

let turnSeq = 0;
const nextTurnId = () => `t${++turnSeq}`;

/**
 * Renders the **bold** subset the proposals use. Deliberately not a markdown
 * library: summaries are built server-side from a fixed set of templates, and
 * the only markup in them is emphasis on the values the reader needs to check.
 */
function Emphasised({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={i} className="font-semibold text-foreground">
            {part.slice(2, -2)}
          </strong>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

/**
 * The command drawer.
 *
 * Opens out of the sidebar. Page content shifts aside when the sheet would
 * cover it — the same push as the agenda quick view and the quality review —
 * so the thing you are working on stays readable beside the drawer. Full
 * desktop height, matching the Help panel it shares a rail with, so the two
 * read as the same kind of surface. A card that needs more room scrolls
 * inside the white sheet.
 */
export default function CommandPanel() {
  const pathname = usePathname();
  const router = useRouter();
  const { role, tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const hidden =
    HIDDEN_PREFIXES.some((p) => pathname.startsWith(p)) ||
    HIDDEN_CONTAINS.some((p) => pathname.includes(p));
  const {
    open,
    turns,
    pending,
    busy,
    closePanel,
    setTurns,
    setPending,
    setBusy,
    reset,
  } = useCommandPanel();
  const { setDockOpen } = useLeftDock();

  const [draft, setDraft] = useState("");
  /** Which turn is mid-write, so its card can say so rather than a spinner
   *  floating at the bottom of an otherwise unchanged plan. */
  const [runningTurnId, setRunningTurnId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Same room question as Help, the agenda quick view and the quality review.
  // `shown` so a route that does not draw the sheet cannot keep holding the
  // page aside after navigation.
  const shown = open && !hidden;
  const dockClaim = leftDockSheetClearance(COMMAND_PANEL_WIDTH);
  const pushing = useLeftDockPush(dockClaim, shown, { pushWithoutColumn: true });
  const collapseNav = useNavRoom(dockClaim, shown);
  useEffect(() => {
    setDockOpen("command", shown, pushing ? dockClaim : 0, {
      collapseNav,
      overlay: !pushing,
    });
    return () => setDockOpen("command", false);
  }, [shown, pushing, collapseNav, setDockOpen, dockClaim]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // There is no close button on the resting drawer — Escape and the sidebar
  // button are how it goes back in, so Escape has to actually work.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closePanel]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [turns, busy]);

  const examples = useMemo(() => commandsForRole(role as Role | null), [role]);

  /**
   * Voice input for the box.
   *
   * What is dictated here is an instruction that becomes a proposal the user
   * still has to confirm, so speaking is only a faster way to fill the same
   * box — the interpret call, the plan and the confirm are all unchanged. The
   * transcription itself never leaves the machine: lib/speech/dictation.ts
   * refuses any browser that cannot run the model locally rather than falling
   * back to a speech service, which is what keeps a spoken instruction no more
   * disclosed than a typed one.
   *
   * `onSessionStart` fires when the engine actually opens, not when the button
   * is pressed, so the microphone appends to whatever is in the box at that
   * instant. A first-use model download can sit between the two, and anything
   * typed during that wait is still part of the user's sentence.
   */
  const dictationBaseRef = useRef("");
  const dictation = useDictation({
    // Bound to the drawer: closing it closes the microphone, whether the user
    // left by Escape, the rail button or the X.
    enabled: open,
    // Start fetching the language pack when the drawer opens rather than when
    // the mic is pressed. On nearly every machine it is already installed and
    // this does nothing; where it isn't, it moves a once-ever wait off the
    // moment someone has just decided to speak.
    prefetch: true,
    onSessionStart: () => {
      dictationBaseRef.current = draft;
    },
    onTranscript: ({ final, interim }) =>
      setDraft(
        composeDictatedText({
          base: dictationBaseRef.current,
          final,
          interim,
          maxChars: COMMAND_UTTERANCE_MAX_CHARS,
        })
      ),
  });

  /** The meeting the user is looking at, so "discussion" can be matched
   *  against its sections without loading every district agenda into the
   *  prompt. */
  const focusMeetingId = useMemo(() => {
    const m = /\/meetings\/([0-9a-f-]{36})/i.exec(pathname);
    return m?.[1] ?? null;
  }, [pathname]);

  /**
   * Send one utterance and append the answer.
   *
   * `priorOverride` carries the slots gathered so far. It is passed explicitly
   * rather than read from state because a choice click both sets the state and
   * sends in the same tick, and the state update would not have landed yet.
   */
  const send = useCallback(
    async (
      utterance: string,
      priorOverride?: ResolvedArgs,
      echoParsed?: ParsedCommand | null
    ) => {
      const text = utterance.trim();
      if (!text || busy) return;

      const id = nextTurnId();
      setTurns((prev) => [...prev, { id, you: text }]);
      setBusy(true);

      // Prior turns, so a follow-up like "next Tuesday" is read in context.
      const history = turns
        .slice(-3)
        .flatMap((t) =>
          t.proposal && "summary" in t.proposal
            ? [
                { role: "user" as const, content: t.you },
                { role: "assistant" as const, content: t.proposal.summary },
              ]
            : [{ role: "user" as const, content: t.you }]
        );

      try {
        const res = await fetch(`${prefix}/api/commands/interpret`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            utterance: text,
            prior: priorOverride ?? pending,
            // Present only when answering a question the panel asked, which
            // tells the server to re-use this reading instead of paying for a
            // fresh interpretation of what is really just a button label.
            ...(echoParsed ? { parsed: echoParsed } : {}),
            history,
            meetingId: focusMeetingId,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          const message =
            typeof data?.error === "string"
              ? data.error
              : "Something went wrong reading that.";
          setTurns((prev) => prev.map((t) => (t.id === id ? { ...t, error: message } : t)));
          return;
        }
        const proposal = data?.proposal as CommandProposal | undefined;
        if (!proposal) {
          setTurns((prev) =>
            prev.map((t) => (t.id === id ? { ...t, error: "No answer came back." } : t))
          );
          return;
        }
        const reading = (data?.parsed ?? echoParsed ?? null) as ParsedCommand | null;
        const meta = (data?.meta ?? null) as CommandRunMeta | null;
        setTurns((prev) =>
          prev.map((t) => (t.id === id ? { ...t, proposal, parsed: reading, meta } : t))
        );
        // Carry forward whatever has been pinned down, so the next turn only
        // has to supply the missing piece.
        if ("args" in proposal) setPending(proposal.args);
        else setPending({});
      } catch {
        setTurns((prev) =>
          prev.map((t) => (t.id === id ? { ...t, error: "Couldn't reach the server." } : t))
        );
      } finally {
        setBusy(false);
      }
    },
    [busy, focusMeetingId, pending, prefix, setBusy, setPending, setTurns, turns]
  );

  /** Answer a "which one?" by writing the choice into the slot it names and
   *  re-running the same command. */
  const choose = useCallback(
    (
      proposal: Extract<CommandProposal, { kind: "choose" }>,
      option: ChoiceOption,
      parsed: ParsedCommand | null
    ) => {
      const merged: ResolvedArgs = { ...proposal.args, [proposal.field]: option.value };
      setPending(merged);
      // The label is what the user sees themselves having said; `parsed` is
      // what the server resolves against.
      void send(option.label, merged, parsed ?? { command: proposal.command });
    },
    [send, setPending]
  );

  /** Carry out a confirmed proposal. */
  const confirm = useCallback(
    async (turnId: string, steps: PlanStep[]) => {
      if (busy || steps.length === 0) return;
      setBusy(true);
      setRunningTurnId(turnId);
      try {
        const res = await fetch(`${prefix}/api/commands/execute`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The rows the reader left ticked, never the whole proposal — the
          // card and the write have to agree about what is happening.
          body: JSON.stringify({ steps }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          const message =
            typeof data?.error === "string" ? data.error : "That didn't go through.";
          setTurns((prev) => prev.map((t) => (t.id === turnId ? { ...t, error: message } : t)));
          return;
        }
        setTurns((prev) =>
          prev.map((t) => (t.id === turnId ? { ...t, done: data.result } : t))
        );
        setPending({});
        // The agenda the user is looking at may be the one that just changed.
        router.refresh();
      } catch {
        setTurns((prev) =>
          prev.map((t) => (t.id === turnId ? { ...t, error: "Couldn't reach the server." } : t))
        );
      } finally {
        setBusy(false);
        setRunningTurnId(null);
      }
    },
    [busy, prefix, router, setBusy, setPending, setTurns]
  );

  if (hidden) return null;

  const resting = turns.length === 0;

  const composer = (
    <div className="space-y-2">
      {/* One line, never more: what the microphone is doing, or why it isn't.
          Above the box rather than below it because a failure hands over to
          the machine's own dictation, and osDictationHint() says "the box
          below" — the sentence has to point at the right thing.

          Mounted always, emptied rather than removed: a live region inserted
          at the same moment its text appears is not reliably announced. */}
      <p
        aria-live="polite"
        className="px-1 text-xs text-muted-foreground empty:hidden"
      >
        {dictation.preparing ? (
          <span className="flex items-center gap-2">
            <Loader2 className="size-3 animate-spin" strokeWidth={2} aria-hidden />
            Getting on-device speech ready — press again to cancel.
          </span>
        ) : dictation.listening ? (
          <span className="flex items-center gap-2">
            <span
              className="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive"
              aria-hidden
            />
            Listening — your voice stays on this device.
          </span>
        ) : dictation.error ? (
          <span className="text-destructive">
            {dictation.error} {dictation.hint}
          </span>
        ) : null}
      </p>
      <form
        className="flex items-center gap-2 rounded-2xl border border-border bg-card p-2 pl-4 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          // Sending mid-sentence would take the half-said thing with it, so
          // close the microphone rather than leave it live over an empty box.
          dictation.stop();
          const text = draft;
          setDraft("");
          void send(text);
        }}
      >
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => {
            // Typing over a live dictation makes the two fight over the box:
            // the next transcript update would rewrite the edit from a base
            // captured before it. The keyboard wins.
            dictation.stop();
            setDraft(e.target.value);
          }}
          placeholder={
            dictation.listening
              ? "Listening…"
              : resting
              ? "Type your question or instruction…"
              : "Ask a follow-up…"
          }
          maxLength={COMMAND_UTTERANCE_MAX_CHARS}
          disabled={busy}
          aria-label="What should I do?"
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-60"
        />
        {/* Absent, not disabled, on a browser that will never transcribe
            locally — there is nothing to enable there, and the box still takes
            the operating system's own dictation with no control of ours. */}
        {dictation.available && (
          <button
            type="button"
            onClick={dictation.toggle}
            disabled={busy}
            // Deliberately still live while the language pack downloads —
            // that wait can run to twenty seconds, and a spinner nobody can
            // dismiss is worse than the wait itself. Pressing again drops it;
            // the download carries on in the background either way.
            aria-label={
              dictation.preparing
                ? "Cancel dictation"
                : dictation.listening
                ? "Stop dictating"
                : "Dictate"
            }
            aria-pressed={dictation.listening || dictation.preparing}
            title="Speak your instruction. Transcribed on this device."
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-40",
              dictation.listening || dictation.preparing
                ? "bg-destructive/10 text-destructive"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            {dictation.preparing ? (
              <Loader2 className="size-4 animate-spin" strokeWidth={2} />
            ) : dictation.listening ? (
              <Square className="size-3.5 fill-current" strokeWidth={2} />
            ) : (
              <Mic className="size-4" strokeWidth={2} />
            )}
          </button>
        )}
        <button
          type="submit"
          disabled={busy || !draft.trim()}
          aria-label="Send"
          className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-600 text-white transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin" strokeWidth={2} />
          ) : (
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          )}
        </button>
      </form>
    </div>
  );

  return (
    // Same left-dock sheet shell as the help panel: full-height, inset from
    // the rail by md:p-4 rather than flush against it.
    <div
      className="pointer-events-none fixed inset-x-0 top-[calc(3.5rem+var(--banner-offset,0px))] bottom-0 z-30 flex md:inset-x-auto md:top-[var(--banner-offset,0px)] md:left-[var(--panel-dock-left,var(--sidebar-width,4rem))] md:p-4"
      aria-hidden={!open}
    >
      <AnimatePresence>
        {open && (
          <motion.aside
            key="command-panel"
            aria-label="Do It For Me"
            initial={{ x: -COMMAND_PANEL_WIDTH, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: -COMMAND_PANEL_WIDTH, opacity: 0 }}
            transition={{ type: "tween", duration: 0.22, ease: "easeOut" }}
            className={cn(
              "pointer-events-auto flex h-full w-full flex-col border-r border-border-light bg-card",
              // The drawer proper: fixed width, full desktop height — matching
              // the help panel's size and chrome exactly.
              "md:w-[424px] md:overflow-hidden md:rounded-lg md:border md:border-border-light md:shadow-[var(--shadow-sm)]"
            )}
          >
            {resting ? (
              <div className="flex min-h-0 flex-1 flex-col justify-start gap-5 p-7">
                <div className="flex items-start">
                  <h2 className="flex-1 font-display text-[31px] leading-[1.08] font-extrabold tracking-tight text-foreground">
                    Ask me
                    <br />
                    anything
                  </h2>
                  <button
                    type="button"
                    onClick={closePanel}
                    aria-label="Close Do It For Me"
                    className="-mr-1 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <X className="size-4" strokeWidth={2} />
                  </button>
                </div>
                {examples.length > 0 && (
                  <ul className="flex flex-wrap gap-2">
                    {examples.map((command) => (
                      <li key={command.id}>
                        <button
                          type="button"
                          onClick={() => {
                            // Fills the box rather than firing. These users open
                            // the app about once a month; seeing the shape of a
                            // request and editing it is the whole value of an
                            // example.
                            dictation.stop();
                            setDraft(command.example);
                            inputRef.current?.focus();
                          }}
                          title={command.example}
                          className="rounded-full border border-border bg-muted px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted/70"
                        >
                          {command.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {composer}
              </div>
            ) : (
              <>
                <header className="flex shrink-0 items-center gap-2 border-b border-border px-7 pt-5 pb-3.5">
                  <h2 className="flex-1 font-display text-[19px] font-extrabold tracking-tight text-foreground">
                    What can I do for you? (beta)
                  </h2>
                  <button
                    type="button"
                    onClick={reset}
                    className="rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    onClick={closePanel}
                    aria-label="Close Do It For Me"
                    className="rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <X className="size-4" strokeWidth={2} />
                  </button>
                </header>

                {/* One flat white surface top to bottom now — header and
                    footer get a border to seam them against this, rather than
                    the color change that used to do that job against navy. */}
                <div
                  ref={scrollRef}
                  className="min-h-0 flex-1 overflow-y-auto px-7 py-4"
                >
                  <ul className="space-y-4">
                    {turns.map((turn) => (
                      <TurnCard
                        key={turn.id}
                        turn={turn}
                        prefix={prefix}
                        busy={busy}
                        running={runningTurnId === turn.id}
                        onChoose={choose}
                        onConfirm={confirm}
                      />
                    ))}
                  </ul>
                  {busy && !runningTurnId && (
                    <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" strokeWidth={2} />
                      Reading that…
                    </p>
                  )}
                </div>

                <div className="shrink-0 border-t border-border px-7 pt-3.5 pb-5">{composer}</div>
              </>
            )}
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}

function TurnCard({
  turn,
  prefix,
  busy,
  running,
  onChoose,
  onConfirm,
}: {
  turn: CommandTurn;
  prefix: string;
  busy: boolean;
  running: boolean;
  onChoose: (
    proposal: Extract<CommandProposal, { kind: "choose" }>,
    option: ChoiceOption,
    parsed: ParsedCommand | null
  ) => void;
  /** The steps are the ticked ones, which may be fewer than the proposal's. */
  onConfirm: (turnId: string, steps: PlanStep[]) => void;
}) {
  const { proposal, done, error } = turn;
  return (
    <li className="space-y-3">
      {/* What the person said, on the right — the one bubble in the panel. */}
      <div className="flex justify-end">
        <div className="max-w-[92%] rounded-2xl rounded-tr-sm bg-primary px-3 py-2 text-sm text-primary-foreground">
          {turn.you}
        </div>
      </div>

      {error && (
        <p className="rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {/* Carried out. The plan becomes a record: same rows, past tense, ticked. */}
      {done && (
        <div className="space-y-2.5">
          <Eyebrow>
            {done.steps && done.steps.length > 1
              ? `Done · ${done.steps.filter((s) => s.ok).length} of ${done.steps.length}`
              : "Done"}
          </Eyebrow>
          {done.steps && done.steps.length > 1 ? (
            <div className="overflow-hidden rounded-xl border border-border">
              {done.steps.map((step, i) => (
                <Row
                  key={i}
                  bullet={step.ok ? "done" : "failed"}
                  last={i === done.steps!.length - 1}
                >
                  <Emphasised text={step.summary} />
                  {step.error && (
                    <span className="mt-0.5 block text-xs text-destructive">{step.error}</span>
                  )}
                </Row>
              ))}
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-border">
              <Row bullet="done" last>
                <Emphasised text={done.message} />
              </Row>
            </div>
          )}
          {done.href && (
            <a
              href={`${prefix}${done.href}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3.5 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
            >
              <SquareArrowRight className="size-4" strokeWidth={2} />
              {done.hrefLabel ?? "Open it"}
            </a>
          )}
          <Footnote>It&apos;s a draft until you publish it, so nothing is public yet.</Footnote>
        </div>
      )}

      {!done && !error && proposal && (
        <ProposalCard
          proposal={proposal}
          busy={busy}
          running={running}
          onChoose={(p, option) => onChoose(p, option, turn.parsed ?? null)}
          onConfirm={(steps) => onConfirm(turn.id, steps)}
        />
      )}

      {/* Under the answer, once per turn — it describes the reading, so it
          stays put when a plan later becomes a record. */}
      <AiRunMeta meta={turn.meta} />
    </li>
  );
}

/** Small caps label above a card. Carries the step count, which is the reader's
 *  one cheap check that the whole sentence survived. */
function Eyebrow({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[10px] font-bold tracking-[0.1em] uppercase text-muted-foreground">
      {children}
    </p>
  );
}

function Footnote({ children }: { children: React.ReactNode }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>;
}

/**
 * One line of a plan. The bullet carries the state; nothing else moves.
 *
 * `skipped` is a row that will not run — unticked, or hanging off one that
 * was. It keeps its place in the list rather than disappearing: a plan that
 * silently shortens gives the reader nothing to check their sentence against.
 *
 * Passing `onToggle` makes the whole row the checkbox. The bullet is the only
 * thing that changes shape, so a plan being edited still reads as the same
 * plan.
 */
function Row({
  bullet,
  index,
  last,
  onToggle,
  toggleLabel,
  toggleHint,
  children,
}: {
  bullet: "pending" | "running" | "done" | "failed" | "skipped";
  index?: number;
  last?: boolean;
  /** Present only while the plan can still be edited. */
  onToggle?: () => void;
  /** What the checkbox is called, for a reader who cannot see the row. */
  toggleLabel?: string;
  /** Why this row cannot be ticked back on by itself. */
  toggleHint?: string;
  children: React.ReactNode;
}) {
  const skipped = bullet === "skipped";
  const bulletMark =
    bullet === "done" ? (
      <span className="flex size-5 items-center justify-center rounded-full bg-accent-600 text-white">
        <Check className="size-3" strokeWidth={3.5} />
      </span>
    ) : bullet === "failed" ? (
      <span className="flex size-5 items-center justify-center rounded-full bg-destructive text-white">
        <X className="size-3" strokeWidth={3} />
      </span>
    ) : bullet === "running" ? (
      <Loader2 className="size-4 animate-spin text-accent-600" strokeWidth={2.5} />
    ) : skipped ? (
      <span className="flex size-5 items-center justify-center rounded-full border border-dashed border-border bg-transparent text-muted-foreground">
        {index}
      </span>
    ) : (
      <span className="flex size-5 items-center justify-center rounded-full border border-accent-200 bg-accent-50 text-accent-600">
        {index}
      </span>
    );

  const body = (
    <>
      <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold">
        {bulletMark}
      </span>
      <span className="flex-1 text-sm leading-snug text-muted-foreground">
        {/* The strike goes on the sentence, not the row: a hint explaining why
            the row is off must stay readable. */}
        <span className={cn(skipped && "line-through opacity-60")}>{children}</span>
        {skipped && toggleHint && (
          <span className="mt-0.5 block text-xs">{toggleHint}</span>
        )}
      </span>
    </>
  );

  const className = cn("flex gap-2.5 px-3 py-2.5", !last && "border-b border-border");

  if (!onToggle) return <div className={className}>{body}</div>;

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={!skipped}
      aria-label={toggleLabel}
      onClick={onToggle}
      className={cn(className, "w-full text-left transition-colors hover:bg-muted")}
    >
      {body}
    </button>
  );
}

/**
 * The rest of the reading, held while a question is answered.
 *
 * Dashed rather than solid: it is context, not something to act on. Its real
 * job is to prove the sentence is still intact — a question that shows nothing
 * looks identical to one that has thrown the command away.
 */
function Held({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <div className="rounded-lg border border-dashed border-border bg-surface px-3 py-2.5">
      <p className="text-xs leading-relaxed text-muted-foreground">
        <Emphasised text={text} />
      </p>
    </div>
  );
}

/**
 * What the sentence asked for that no step will do.
 *
 * Deliberately outside the plan box and visually unlike a step: a half of the
 * request that is not happening must never be mistakable for one that is.
 */
function NotDoing({ note }: { note?: string }) {
  if (!note) return null;
  return (
    <div className="flex gap-2.5 rounded-lg border border-border border-l-[3px] border-l-muted-foreground bg-surface px-3 py-2.5">
      <svg viewBox="0 0 24 24" className="mt-px size-4 shrink-0 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8h.01M11 12h1v4h1" />
      </svg>
      <p className="flex-1 text-xs leading-relaxed text-muted-foreground">{note}</p>
    </div>
  );
}

function ProposalCard({
  proposal,
  busy,
  running,
  onChoose,
  onConfirm,
}: {
  proposal: CommandProposal;
  busy: boolean;
  running: boolean;
  onChoose: (
    proposal: Extract<CommandProposal, { kind: "choose" }>,
    option: ChoiceOption
  ) => void;
  onConfirm: (steps: PlanStep[]) => void;
}) {
  if (proposal.kind === "ready") {
    return (
      <ReadyPlan
        proposal={proposal}
        busy={busy}
        running={running}
        onConfirm={onConfirm}
      />
    );
  }

  if (proposal.kind === "choose") {
    return (
      <div className="space-y-2.5">
        <Eyebrow>One thing first</Eyebrow>
        <p className="text-sm font-semibold text-foreground">
          <Emphasised text={proposal.question} />
        </p>
        <ul className="overflow-hidden rounded-xl border border-border">
          {proposal.options.map((option, i) => (
            <li key={option.value}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onChoose(proposal, option)}
                className={cn(
                  "w-full px-3 py-2.5 text-left transition-colors hover:bg-muted",
                  i > 0 && "border-t border-border",
                  busy && "opacity-50"
                )}
              >
                <span className="block text-sm font-medium text-foreground">
                  {option.label}
                </span>
                {option.detail && (
                  <span className="block text-xs text-muted-foreground">{option.detail}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
        <Held text={proposal.held} />
        <NotDoing note={proposal.note} />
      </div>
    );
  }

  if (proposal.kind === "needs_input") {
    return (
      <div className="space-y-2.5">
        <Eyebrow>One thing first</Eyebrow>
        <p className="text-sm font-semibold text-foreground">
          <Emphasised text={proposal.question} />
        </p>
        <Held text={proposal.held} />
        <NotDoing note={proposal.note} />
      </div>
    );
  }

  if (proposal.kind === "unknown") {
    return <UnknownProposal proposal={proposal} />;
  }

  // denied — nothing went wrong, the request is just outside the set.
  return (
    <div className="space-y-2.5">
      <Eyebrow>Can&apos;t do that one</Eyebrow>
      <p className="text-sm leading-relaxed text-foreground">
        <Emphasised text={proposal.message} />
      </p>
    </div>
  );
}

/**
 * The "can't do that one" card, plus — when the sentence matched a Help topic
 * — the exact same "Show me" / "Watch video" actions the Help panel itself
 * offers for it (`HelpTopicActions` in help-panel.tsx). Same styling, same
 * `spotlightTarget`/`HelpVideoDialog`, so a reader who has used one has used
 * both.
 *
 * "Show me" only renders when its target (or `tourOpenTrigger`, for one
 * behind a menu) is actually in the current page's DOM — this panel has no
 * way to navigate the reader anywhere first, so a target on a different page
 * just isn't offered, the same way Help's own `hasAnchor` degrades.
 */
function UnknownProposal({
  proposal,
}: {
  proposal: Extract<CommandProposal, { kind: "unknown" }>;
}) {
  const [videoOpen, setVideoOpen] = useState(false);
  const topic = proposal.helpTopic;
  const onPage =
    !!topic?.tourTarget &&
    typeof document !== "undefined" &&
    !!document.querySelector(
      `[data-tour="${topic.tourOpenTrigger ?? topic.tourTarget}"]`
    );
  // Points at whichever button(s) actually render below — computed from the
  // same `onPage` check the buttons themselves use, so the nudge can never
  // name a button that isn't there.
  const nudge = onPage
    ? topic?.hasVideo
      ? "Click **Show me** below, or watch the video, to see how."
      : "Click **Show me** below to see how."
    : topic?.hasVideo
      ? "Watch the video below to see how."
      : null;

  return (
    <div className="space-y-2.5">
      <Eyebrow>Can&apos;t do that one</Eyebrow>
      <p className="text-sm leading-relaxed text-foreground">
        <Emphasised text={proposal.message} />
        {nudge && (
          <>
            {" "}
            <Emphasised text={nudge} />
          </>
        )}
      </p>
      {topic && (onPage || topic.hasVideo) && (
        <div className="flex flex-wrap items-center gap-2">
          {onPage && (
            <button
              type="button"
              onClick={() =>
                spotlightTarget(topic.tourTarget!, {
                  openTrigger: topic.tourOpenTrigger,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3.5 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90"
            >
              <Play className="size-3.5" strokeWidth={2} />
              Show me
            </button>
          )}
          {topic.hasVideo && (
            <button
              type="button"
              onClick={() => setVideoOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary-100 px-3.5 py-2 text-sm font-semibold text-primary-900 transition-opacity hover:opacity-90"
            >
              <Play className="size-3.5" strokeWidth={2} />
              Watch video
            </button>
          )}
        </div>
      )}
      {videoOpen && topic && (
        <HelpVideoDialog
          topicId={topic.id}
          title={topic.title}
          onClose={() => setVideoOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * A plan, with each row a tick the reader can clear.
 *
 * The plan the model proposed is a reading of a sentence, and a reading can be
 * right about three of four things. Retyping the sentence to lose one date was
 * the only way out of that, so each row is now a checkbox and the confirm
 * button carries only what is still ticked. The ticks are UI state and nothing
 * else — the steps that cross the wire are rebuilt from them, and the executor
 * re-checks every one as though it had arrived cold.
 *
 * Single-row plans have no checkboxes: not pressing the button is already the
 * way to not do one thing.
 */
function ReadyPlan({
  proposal,
  busy,
  running,
  onConfirm,
}: {
  proposal: Extract<CommandProposal, { kind: "ready" }>;
  busy: boolean;
  running: boolean;
  onConfirm: (steps: PlanStep[]) => void;
}) {
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(() => new Set<string>());

  const rows = useMemo(() => planRows(proposal.steps), [proposal.steps]);
  const skipped = useMemo(
    () => skippedRowKeys(rows, proposal.steps, unticked),
    [rows, proposal.steps, unticked]
  );

  const keptCount = rows.length - skipped.size;
  const editable = rows.length > 1 && !running && !busy;
  // Date rows are meetings; anything else is a step. The count is the reader's
  // one cheap check that the whole sentence survived, so it has to be named.
  const dates = proposal.steps.length === 1 ? proposal.steps[0].args.dates : undefined;
  const noun = dates && dates.length > 1 ? "meetings" : "steps";

  const label =
    skipped.size > 0
      ? `${keptCount} of ${rows.length} ${noun}`
      : dates && dates.length > 1
        ? `${dates.length} meetings`
        : rows.length === 1
          ? "1 step"
          : `${rows.length} steps`;

  const toggle = (key: string) =>
    setUnticked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="space-y-2.5">
      <Eyebrow>{running ? "Working…" : `Here's the plan · ${label}`}</Eyebrow>
      <div className="overflow-hidden rounded-xl border border-border">
        {rows.map((row, i) => {
          const off = skipped.has(row.key);
          // Off because the step it hangs off is off — ticking it back on by
          // itself would ask for a section on a meeting nobody is creating.
          const dependent = off && !unticked.has(row.key);
          return (
            <Row
              key={row.key}
              // No fake progress: a single request carries out the whole plan,
              // so the honest running state is "all of it, in flight" — which
              // step finished is only knowable once it comes back.
              bullet={off ? "skipped" : running ? "running" : "pending"}
              index={i + 1}
              last={i === rows.length - 1}
              onToggle={editable && !dependent ? () => toggle(row.key) : undefined}
              toggleLabel={row.text.replace(/\*\*/g, "")}
              toggleHint={dependent ? "Needs the step above it." : undefined}
            >
              <Emphasised text={row.text} />
            </Row>
          );
        })}
      </div>
      <NotDoing note={proposal.note} />
      <Footnote>
        {running
          ? "Steps run in order. If one fails, the ones before it stay done — you'll see which."
          : keptCount === 0
            ? "Nothing is ticked, so there's nothing to do — tick a row to put it back."
            : skipped.size > 0
              ? `${skipped.size} unticked ${skipped.size === 1 ? "row is" : "rows are"} being left out. Nothing is saved until you press the button.`
              : rows.length > 1
                ? "Untick anything you don't want. Nothing is saved until you press the button."
                : "Nothing is saved until you press the button."}
      </Footnote>
      <button
        type="button"
        disabled={busy || keptCount === 0}
        onClick={() => onConfirm(stepsForSelection(proposal.steps, rows, skipped))}
        className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent-600 px-3 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {running ? (
          <>
            <Loader2 className="size-4 animate-spin" strokeWidth={2} />
            Working…
          </>
        ) : (
          <>
            <Check className="size-4" strokeWidth={2.5} />
            {/* Names the act, never "Confirm" — the button is the last thing
                read before a write, so it says what the write is, including
                when the reader has narrowed it. */}
            {confirmLabelFor(rows, skipped, proposal.confirmLabel)}
          </>
        )}
      </button>
    </div>
  );
}
