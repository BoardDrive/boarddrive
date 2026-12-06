"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ensureDictationModel,
  hasOnDeviceEngine,
  osDictationHint,
  prepareDictation,
  probeDictation,
  startDictation,
  type DictationReadiness,
  type DictationSession,
} from "@/lib/speech/dictation";

/**
 * One microphone button's worth of state.
 *
 * `dictation.ts` is the API boundary and knows nothing about React;
 * `draft.ts` decides what a field should read at any instant. This is the
 * third piece: when the engine is running, what it is doing while it starts,
 * and making sure it is never still listening after the surface that opened it
 * has gone.
 *
 * The probe is deliberately lazy. `enabled` is what a host passes when its
 * panel is actually open, because the capability check is cheap but pointless
 * on every page load, and — more importantly — flipping it back to false is
 * how a closing panel guarantees the microphone closes with it. A host that
 * unmounts on close can pass `true` and rely on unmount instead; both paths
 * end at the same `abort()`.
 *
 * Nothing here reaches for a cloud fallback. That decision belongs to
 * `dictation.ts` and is the reason this whole feature stays outside the
 * disclosure boundary — words become text on the speaker's own machine, and a
 * browser that cannot do that gets no microphone rather than a remote one.
 */

export interface DictationControl {
  /**
   * Whether to render a microphone at all. False until the first probe
   * answers, and false forever on a browser that will never transcribe
   * locally — Firefox, every iOS browser, desktop Linux. Those users are not
   * stranded and are deliberately not lectured either: the field is an
   * ordinary input, so their operating system's own dictation types into it
   * with no control of ours, and a standing instruction to that effect under
   * every box would be clutter for the people who never dictate. `hint` is
   * for the narrower case — a press that was supposed to work and didn't.
   */
  available: boolean;
  /** The engine is listening. */
  listening: boolean;
  /** A language pack is being fetched. Can take seconds on first use. */
  preparing: boolean;
  /** Set when a start attempt failed or the engine stopped badly. */
  error: string | null;
  /**
   * How to dictate using the machine's own dictation instead — worded for a
   * field that sits BELOW the message ("speak into the box below"), which is
   * where it has to be rendered.
   */
  hint: string;
  start(): void;
  stop(): void;
  toggle(): void;
}

export interface UseDictationOptions {
  /**
   * Probe and allow sessions only while true. Flipping to false stops any
   * session in flight — see the note above.
   */
  enabled?: boolean;
  /**
   * Every recognition update, with the whole session's transcript so far.
   * Feed both halves to `composeDictatedText`.
   */
  onTranscript(update: { final: string; interim: string }): void;
  /**
   * Start fetching the language pack as soon as the host is enabled, instead
   * of waiting for the first press.
   *
   * The pack is a once-per-machine download — the same SODA component Chrome
   * Live Caption uses — so on most machines this finds it already installed
   * and costs nothing. Where it doesn't, the alternative is making the user
   * wait at the worst possible moment: after they have already decided to
   * speak. It runs silently: no spinner, no error, nothing rendered. A press
   * that arrives mid-download still waits, just for less of it.
   *
   * Off by default, and deliberately a decision each host makes rather than
   * something this hook does on its own — a surface where hardly anyone
   * dictates should not pull a background download for everyone who opens it.
   */
  prefetch?: boolean;
  /**
   * Ask the browser whether the model is installed as soon as the host is
   * enabled (default), or only when the microphone is pressed.
   *
   * Lazy is for a host that renders on page load rather than on a click, like
   * the item editor's fields: there `available` comes from the synchronous
   * `hasOnDeviceEngine()` until a press finds out more. Not just a saving —
   * Chromium's headless build crashes the tab on the async probe, which a
   * page-load probe would do to every Playwright run that opens the page.
   * `prefetch` has no effect when lazy.
   */
  probeOnEnable?: boolean;
  /**
   * Fires once, immediately before the engine starts listening — NOT when the
   * button is pressed. The gap between the two can be a twenty-second model
   * download, and a host that captured its field's contents on the click
   * would silently discard anything typed during the wait.
   */
  onSessionStart?(): void;
  /**
   * Fires once when a session that was listening finishes, saying why:
   * `stopped` — the user pressed stop; `ended` — the engine closed on its own,
   * which in practice means a long silence; `error` — it failed (`error` holds
   * the message). Not fired when the host disables or unmounts, which aborts.
   */
  onSessionEnd?(reason: "stopped" | "ended" | "error"): void;
}

export function useDictation({
  enabled = true,
  prefetch = false,
  probeOnEnable = true,
  onTranscript,
  onSessionStart,
  onSessionEnd,
}: UseDictationOptions): DictationControl {
  const [available, setAvailable] = useState(false);
  const [listening, setListening] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState("");
  // Lazy hosts only: a press that found dictation won't work here.
  const [refused, setRefused] = useState(false);
  const engineExists = useSyncExternalStore(subscribeNever, hasOnDeviceEngine, () => false);

  const sessionRef = useRef<DictationSession | null>(null);
  // The engine outlives a render, so its callbacks must not close over one.
  // Seeded with the first render's pair and re-pointed after every render —
  // in an effect rather than in the render body, which is a write to a ref
  // during render and a real hazard under concurrent rendering, not just a
  // lint rule. Nothing here fires before mount, so the seed is only ever read
  // if a session somehow starts in the same tick as the first paint.
  const transcriptRef = useRef(onTranscript);
  const startRef = useRef(onSessionStart);
  const endRef = useRef(onSessionEnd);
  useEffect(() => {
    transcriptRef.current = onTranscript;
    startRef.current = onSessionStart;
    endRef.current = onSessionEnd;
  });

  /**
   * A download that waited out its timeout without landing.
   *
   * Desktop Linux is what this is for: Chrome there answers `downloadable`,
   * accepts the install, reports progress and never finishes, so nothing in
   * the capability probe ever says "no". Left alone, the microphone keeps
   * inviting presses that each cost twenty seconds and end in the same
   * message. One stall is enough to stop offering it.
   *
   * Not permanent, though — a slow connection reaches the same dead end and
   * genuinely does recover. The probe below clears this the moment the pack
   * reports ready, so a district on bad wifi gets the microphone back on the
   * next open rather than after a page reload.
   */
  const stalledRef = useRef(false);
  const prefetchedRef = useRef(false);

  // `probeDictation` reports without installing, so this costs a capability
  // read and no download; the fetch below is the part that can cost anything,
  // and only when the host asked for it.
  useEffect(() => {
    if (!enabled || !probeOnEnable) return;
    let cancelled = false;
    void (async () => {
      const readiness: DictationReadiness = await probeDictation();
      if (cancelled) return;
      setHint(osDictationHint());

      if (readiness.state === "ready") {
        stalledRef.current = false;
        setAvailable(true);
        return;
      }
      if (readiness.state === "unsupported") {
        setAvailable(false);
        return;
      }
      // Installable, or installing. Offer the microphone unless this host has
      // already watched a download go nowhere.
      setAvailable(!stalledRef.current);

      // Fire and forget: its result is not read, nothing renders while it
      // runs, and a failure is indistinguishable from a slow success here —
      // the press is where that gets decided.
      if (prefetch && !prefetchedRef.current && !stalledRef.current) {
        prefetchedRef.current = true;
        void ensureDictationModel();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, prefetch, probeOnEnable]);

  // A start that has been asked for but has not opened the engine yet. Its own
  // flag rather than `preparing`, because the await below cannot see a state
  // update made while it is suspended — this is what the resumed start reads
  // to find out it was cancelled.
  const wantedRef = useRef(false);

  // Which session a late callback belongs to.
  //
  // The engine's `onend` arrives some time after `stop()`, and a user who
  // stops and immediately starts again can have the new session running by
  // then. Without this, the dead session's `onend` nulls the live one's handle
  // and sets the button back to idle — a microphone still listening with
  // nothing left that can stop it.
  const sessionSeqRef = useRef(0);

  const stop = useCallback(() => {
    wantedRef.current = false;
    if (!sessionRef.current) {
      // Nothing running, but a download may be: clearing the flag above is
      // what stops it opening the microphone when it lands.
      setPreparing(false);
      return;
    }
    sessionRef.current.stop();
    sessionRef.current = null;
    setListening(false);
    endRef.current?.("stopped");
  }, []);

  const start = useCallback(async () => {
    if (sessionRef.current || wantedRef.current) return;
    wantedRef.current = true;
    setError(null);
    setPreparing(true);
    // Installs the language pack if this is the first use, and waits out a
    // download already in flight. Returns whatever is true at the end.
    const readiness = await prepareDictation();
    setPreparing(false);
    // Pressed again while the pack downloaded. Say nothing and open nothing:
    // the download continues in the background and the next press is instant.
    if (!wantedRef.current) return;
    if (readiness.state !== "ready") {
      wantedRef.current = false;
      // Stop offering a microphone that just failed to open. `unsupported` is
      // final; a stall is held only until a probe says otherwise (stalledRef).
      if (readiness.state === "failed") stalledRef.current = true;
      if (readiness.state !== "downloading") {
        setAvailable(false);
        setRefused(true);
      }
      // `prepareDictation` resolves only on ready / failed / unsupported — it
      // waits out a download itself and calls a stalled one failed. The
      // remaining branch is unreachable rather than impossible to type, and it
      // answers honestly rather than silently doing nothing.
      setError(
        readiness.state === "downloading"
          ? "The speech model is still downloading. Try again in a moment."
          : readiness.reason
      );
      return;
    }

    startRef.current?.();
    const id = ++sessionSeqRef.current;
    const current = () => sessionSeqRef.current === id;
    const session = startDictation({
      onTranscript: (update) => {
        if (!current()) return;
        transcriptRef.current(update);
      },
      onError: (message) => {
        if (!current()) return;
        setError(message);
        // Chrome follows an error with `onend`; nulling the handle here is
        // what keeps that from being reported a second time below.
        const wasOpen = sessionRef.current !== null;
        sessionRef.current = null;
        setListening(false);
        if (wasOpen) endRef.current?.("error");
      },
      onEnd: () => {
        // Chrome ends the session itself after a long silence. Land back on
        // the idle button rather than a microphone that looks live.
        if (!current()) return;
        // Null already means stop() or onError got here first and reported.
        const wasOpen = sessionRef.current !== null;
        sessionRef.current = null;
        setListening(false);
        if (wasOpen) endRef.current?.("ended");
      },
    });
    wantedRef.current = false;
    if (!session) return;
    sessionRef.current = session;
    setListening(true);
  }, []);

  const toggle = useCallback(() => {
    if (listening || preparing) stop();
    else void start();
  }, [listening, preparing, start, stop]);

  // Closing the host, or leaving the page, must not leave the microphone open.
  // `abort` rather than `stop`: a transcript still in flight belongs to a
  // surface that no longer exists.
  useEffect(() => {
    if (enabled) return;
    wantedRef.current = false;
    sessionRef.current?.abort();
    sessionRef.current = null;
    setListening(false);
    setPreparing(false);
    setError(null);
  }, [enabled]);

  useEffect(() => {
    return () => {
      wantedRef.current = false;
      sessionRef.current?.abort();
      sessionRef.current = null;
    };
  }, []);

  return {
    available: probeOnEnable ? available : enabled && engineExists && !refused,
    listening,
    preparing,
    error,
    hint,
    start: () => void start(),
    stop,
    toggle,
  };
}

/** The engine check never changes during a page's life. */
function subscribeNever(): () => void {
  return () => {};
}
