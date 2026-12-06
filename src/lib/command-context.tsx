"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  CommandProposal,
  CommandResult,
  CommandRunMeta,
  ParsedCommand,
  ResolvedArgs,
} from "@/lib/commands/types";

/**
 * Width of the command drawer.
 *
 * Slightly narrower than Help (440): it holds one card at a time, not a whole
 * reading surface. Also the distance the drawer slides in from.
 */
export const COMMAND_PANEL_WIDTH = 424;

/**
 * One exchange in the panel. `you` is what was typed, `bot` is what came back.
 * Kept as a flat list rather than a tree because a command conversation is
 * strictly linear — ask, clarify, confirm, done.
 */
export interface CommandTurn {
  id: string;
  /** What the user typed, or the label of the option they picked. */
  you: string;
  /** Rendered under it. Absent while the request is in flight. */
  proposal?: CommandProposal;
  /**
   * The server's reading of the sentence that produced `proposal`. Echoed back
   * when the user answers a "which one?", so the follow-up is resolved against
   * the same reading instead of re-interpreting a button label.
   */
  parsed?: ParsedCommand | null;
  /**
   * What reading this turn cost — model, wait, price.
   *
   * Absent when no model ran, which is every answer to a "which one?". The
   * line simply does not appear on those turns, so its presence is itself the
   * signal that this turn spent money.
   */
  meta?: CommandRunMeta | null;
  /** Set once a proposal has been carried out, so the card stops offering
   *  a confirm button and shows the outcome instead. */
  done?: CommandResult;
  /** Set when the request or the write failed outright. */
  error?: string;
}

/**
 * Conversation state for the "Do It For Me" panel.
 *
 * Lives here rather than in the panel component for the reason the feature
 * exists: the panel must survive navigation. `AppShell` mounts this provider
 * outside `<main>`, so moving between agenda pages re-renders the page and
 * leaves the exchange — and any half-answered command — untouched.
 *
 * `everOpened` latches on and never clears, so closing the panel keeps it
 * mounted for its exit animation and does not re-download the chunk on the
 * next open. Same pattern as help.
 */
interface CommandContextValue {
  open: boolean;
  everOpened: boolean;
  turns: CommandTurn[];
  /** Slots gathered across turns of the command currently being assembled. */
  pending: ResolvedArgs;
  busy: boolean;
  openPanel(): void;
  closePanel(): void;
  setTurns(next: CommandTurn[] | ((prev: CommandTurn[]) => CommandTurn[])): void;
  setPending(next: ResolvedArgs): void;
  setBusy(next: boolean): void;
  /** Drops the exchange and any half-filled command. */
  reset(): void;
}

const CommandContext = createContext<CommandContextValue>({
  open: false,
  everOpened: false,
  turns: [],
  pending: {},
  busy: false,
  openPanel: () => {},
  closePanel: () => {},
  setTurns: () => {},
  setPending: () => {},
  setBusy: () => {},
  reset: () => {},
});

export function CommandProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [turns, setTurns] = useState<CommandTurn[]>([]);
  const [pending, setPending] = useState<ResolvedArgs>({});
  const [busy, setBusy] = useState(false);

  const openPanel = useCallback(() => {
    setOpen(true);
    setEverOpened(true);
  }, []);

  const closePanel = useCallback(() => setOpen(false), []);

  const reset = useCallback(() => {
    setTurns([]);
    setPending({});
    setBusy(false);
  }, []);

  const value = useMemo(
    () => ({
      open,
      everOpened,
      turns,
      pending,
      busy,
      openPanel,
      closePanel,
      setTurns,
      setPending,
      setBusy,
      reset,
    }),
    [open, everOpened, turns, pending, busy, openPanel, closePanel, reset]
  );

  return <CommandContext.Provider value={value}>{children}</CommandContext.Provider>;
}

export function useCommandPanel() {
  return useContext(CommandContext);
}
