/**
 * On-device dictation via the Web Speech API.
 *
 * ── Why this module refuses to fall back ────────────────────────────────
 *
 * The Web Speech API has two backends. The default one streams microphone
 * audio to the browser vendor's servers (Google's in Chrome, Microsoft's in
 * Edge, Apple's in Safari) for recognition:
 * no retention agreement, no way to name the provider, nothing this app can
 * assert about what happens to the audio afterwards. The other, added in
 * Chrome 139 and since in Edge, runs the model locally and guarantees that
 * neither the audio nor the transcript leaves the machine. Nothing here is
 * Chrome-specific: the on-device statics are feature-detected, so a browser
 * that ships them works without a change on this side. Firefox has no speech
 * recognition at all — the constructor is behind a pref that has never
 * shipped on — and every iOS browser is WebKit underneath, whose
 * `webkitSpeechRecognition` is real but cloud-backed.
 *
 * `processLocally` defaults to FALSE, and false does not mean "local please,
 * cloud if you must" — it means the browser picks, silently. So every session
 * this module opens sets it to `true` explicitly and every caller must clear
 * `prepareDictation()` first. When on-device recognition is unavailable
 * the answer is "no dictation here", never "dictate through the cloud instead"
 * — the same fail-closed shape as `getTenantDb()` throwing rather than reaching
 * for another district's data.
 *
 * That is what keeps dictation outside the disclosure boundary: spoken words
 * become text on the speaker's own laptop. The text a user then chooses to
 * summarize is a separate, deliberate act, and THAT is what the
 * summarize-note route logs.
 *
 * ── Ownership of the global types ───────────────────────────────────────
 *
 * This module owns the only `declare global` for `SpeechRecognition` and
 * `webkitSpeechRecognition`, the same way `lib/google/picker.ts` owns the one
 * for `window.gapi`. Don't redeclare them in a component.
 */

/** On-device model states, from `SpeechRecognition.available()`. */
export type OnDeviceAvailability =
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  /** Chrome 139+. Absent on older builds — see assertOnDeviceSupported. */
  processLocally?: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

interface SpeechRecognitionStatic {
  new (): SpeechRecognitionLike;
  /** Chrome 139+ static capability probe. */
  available?: (options: {
    langs: string[];
    processLocally: boolean;
  }) => Promise<OnDeviceAvailability>;
  /** Chrome 139+ model download. Resolves true once the language is installed. */
  install?: (options: { langs: string[] }) => Promise<boolean>;
}

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionStatic;
    webkitSpeechRecognition?: SpeechRecognitionStatic;
  }
}

/** The one language this app dictates in today. */
export const DICTATION_LANG = "en-US";

function getConstructor(): SpeechRecognitionStatic | null {
  if (typeof window === "undefined") return null;
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

/**
 * What the caller can actually do right now.
 *
 * These used to collapse into one boolean plus a sentence, which meant a
 * platform that will NEVER have on-device speech, a model part-way through
 * downloading, and a download that failed all rendered as "the model could not
 * be installed" — a message that reads like something worth retrying even when
 * retrying is futile. They are genuinely different situations and the UI has to
 * be able to tell them apart:
 *
 *  - `ready`        — go.
 *  - `downloading`  — the browser is fetching the language pack. Poll and wait.
 *  - `failed`       — an install that did not take. A retry is reasonable.
 *  - `unsupported`  — this browser/platform will not do it. Stop asking.
 */
export type DictationReadiness =
  | { state: "ready" }
  | { state: "downloading" }
  | { state: "failed"; reason: string }
  | { state: "unsupported"; reason: string };

/**
 * No Web Speech constructor at all. Firefox is the case this actually names:
 * it keeps speech recognition behind `media.webspeech.recognition.enable` and
 * has never shipped it on, so the constructor simply is not there.
 */
const UNSUPPORTED_BROWSER =
  "Dictation needs a recent desktop Chrome or Edge, which can transcribe on your own device. Firefox doesn't support speech recognition.";

/**
 * Shown when the Web Speech constructor exists but the on-device statics do
 * not — an older Chrome, or a WebKit browser (every iOS browser, Chrome for
 * iOS included, is WebKit underneath). WebKit's `webkitSpeechRecognition` is
 * real but routes audio to a speech service, which is exactly what this
 * feature exists to avoid, so its presence must never be read as support.
 */
const NO_ON_DEVICE_ENGINE =
  "This browser can't transcribe on your own device. Dictation is off here rather than sending your voice to a speech service.";

/**
 * Shown when the browser answers "unavailable" — it has the API but will not
 * serve this language on this platform, and says so definitively. Linux is the
 * case that will actually be hit: the SODA component never installs there,
 * which is the same reason Live Caption has never worked on desktop Linux.
 */
const PLATFORM_UNAVAILABLE =
  "This browser can't transcribe on your own device here. On-device speech works on Windows, macOS and ChromeOS; on Linux the model never installs.";

/**
 * A download that never lands.
 *
 * This is the message desktop Linux actually reaches, and it took a real
 * browser to find that out: Chrome there answers `downloadable`, not
 * `unavailable`, so it never takes the honest early exit above — it accepts the
 * install, reports progress, and simply never finishes. So this text has to
 * carry the platform truth too, or a Linux district waits out the timeout and
 * is then invited to retry something that cannot succeed.
 *
 * It ends at the platform fact and says nothing about what to do instead. It
 * used to close with "Write the note from this item's content instead", which
 * was written for the Private note modal — the only caller at the time, and one
 * that never actually rendered this string (it shows osDictationHint() for any
 * not-ready state). The first surface to display it was the command panel,
 * where there is no item and no note. Callers append their own way forward.
 */
const DOWNLOAD_STALLED =
  "The speech model isn't installing. On-device speech works on Windows, macOS and ChromeOS; on Linux it generally never installs.";

const INSTALL_FAILED =
  "The speech model didn't finish installing. Trying again sometimes clears it.";

/**
 * How to dictate using the machine's OWN dictation, for a browser that cannot
 * do it in-page.
 *
 * The point is parity: our transcript box is an ordinary textarea, so every
 * platform's built-in dictation types into it. A Firefox user gets the same
 * card, the same box and the same buttons a Chrome user gets — only the way
 * words arrive differs, and this sentence is that difference.
 *
 * Windows names both options. Voice Access is on-device once its language pack
 * is installed; Win+H is the shortcut most people already know and is
 * cloud-backed, routing audio to Microsoft's speech service. The hint no
 * longer draws that distinction — a product decision — so anyone writing help
 * or training material for districts that care where staff voices go should
 * make it there instead.
 */
export function osDictationHint(): string {
  if (typeof navigator === "undefined") return GENERIC_OS_HINT;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = `${nav.userAgentData?.platform ?? nav.platform ?? ""} ${nav.userAgent ?? ""}`;

  if (/iphone|ipad|ipod/i.test(platform)) {
    return "Tap the microphone on your keyboard and speak into the box below.";
  }
  if (/win/i.test(platform)) {
    return "Use Windows Voice Access or press Win + H to speak into the box below.";
  }
  if (/mac/i.test(platform)) {
    return "Use macOS dictation — press the microphone key, or Fn twice — and speak into the box below.";
  }
  return GENERIC_OS_HINT;
}

const GENERIC_OS_HINT =
  "Use your device's own dictation to speak into the box below, or just type.";

/**
 * Best-effort platform read, used ONLY to word the waiting message — never to
 * refuse. If Chrome ever ships working SODA on Linux the probe will simply
 * return `ready` and none of this is consulted, which is why this is a hint
 * rather than a gate.
 */
export function isLikelyLinux(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? "";
  // Android is Linux-derived and has its own speech stack; exclude it.
  return /linux|x11/i.test(platform) && !/android/i.test(navigator.userAgent ?? "");
}

/**
 * Synchronous: does this browser have an on-device speech engine to ask?
 *
 * Says nothing about whether the language pack is installed — only
 * `probeDictation()` knows that, and it is async. This is for a surface that
 * shows its microphone on page load and defers the real probe to the press:
 * Chromium's headless build crashes the tab on `available()`, so a probe on
 * every page load takes down the Playwright demo and help-capture runs. False
 * on Firefox (no constructor) and WebKit (no `available`), exactly the
 * browsers probeDictation() calls unsupported without asking.
 */
export function hasOnDeviceEngine(): boolean {
  const Recognition = getConstructor();
  return Recognition !== null && typeof Recognition.available === "function";
}

/**
 * Can we dictate on this machine, locally, right now?
 *
 * Reports what Chrome says without acting on it — installing is
 * `ensureDictationModel()`'s job, and waiting out a download is the caller's,
 * because only the caller can show progress while it happens.
 */
export async function probeDictation(
  lang: string = DICTATION_LANG
): Promise<DictationReadiness> {
  const Recognition = getConstructor();
  if (!Recognition) {
    return { state: "unsupported", reason: UNSUPPORTED_BROWSER };
  }

  // No `available()` means no on-device support in this engine. Such a build
  // would happily run its cloud backend and ignore `processLocally` entirely,
  // so it is treated as unsupported rather than as a fallback.
  if (typeof Recognition.available !== "function") {
    return { state: "unsupported", reason: NO_ON_DEVICE_ENGINE };
  }

  try {
    const availability = await Recognition.available({ langs: [lang], processLocally: true });
    switch (availability) {
      case "available":
        return { state: "ready" };
      case "downloading":
        return { state: "downloading" };
      case "downloadable":
        // Nothing has been fetched yet. The caller installs, then re-probes.
        return { state: "failed", reason: INSTALL_FAILED };
      default:
        return { state: "unsupported", reason: PLATFORM_UNAVAILABLE };
    }
  } catch (err) {
    console.error("[dictation] availability probe failed:", err);
    return { state: "unsupported", reason: NO_ON_DEVICE_ENGINE };
  }
}

/**
 * Bring the on-device model to `ready`, waiting out a download if one is in
 * flight. Resolves with whatever is true at the end — the caller renders it.
 *
 * `onProgress` fires when the state changes, so a caller can say "downloading"
 * while this is still working. Polls rather than awaiting `install()` alone
 * because that promise can resolve false while a download is genuinely still
 * running, and because a `downloading` state is known to hang indefinitely on
 * some builds; `timeoutMs` is what stops that hang becoming a spinner nobody
 * ever escapes.
 */
export async function prepareDictation(
  lang: string = DICTATION_LANG,
  onProgress?: (readiness: DictationReadiness) => void,
  timeoutMs = DICTATION_DOWNLOAD_TIMEOUT_MS
): Promise<DictationReadiness> {
  let readiness = await probeDictation(lang);
  if (readiness.state === "ready" || readiness.state === "unsupported") return readiness;

  // Kick off the fetch. Its boolean is deliberately ignored: `false` here does
  // not distinguish "refused" from "still going", and the re-probe below is
  // the authority on which one it was.
  onProgress?.({ state: "downloading" });
  await ensureDictationModel(lang);

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    readiness = await probeDictation(lang);
    if (readiness.state === "ready" || readiness.state === "unsupported") return readiness;
    if (Date.now() >= deadline) {
      // Always the platform message, whichever of `downloading` or
      // `downloadable` it is sitting on. Linux reaches this branch reading
      // `downloadable` — install() refuses and the state never even advances —
      // and telling that user "trying again sometimes clears it" is precisely
      // the retry-forever dead end this whole change exists to remove. Having
      // waited out the timeout without reaching ready IS the stalled case.
      return { state: "failed", reason: DOWNLOAD_STALLED };
    }
    onProgress?.({ state: "downloading" });
    await new Promise((r) => setTimeout(r, DICTATION_POLL_INTERVAL_MS));
  }
}

/**
 * How long to wait for a language pack before calling it stalled. Twenty
 * seconds, not sixty: on the platform this actually fires for the wait is
 * pure dead time, and a minute of it before an honest answer is worse than a
 * slightly impatient timeout on a slow-but-working connection — that case
 * recovers on the next open, since the download continues in the background.
 */
const DICTATION_DOWNLOAD_TIMEOUT_MS = 20_000;
const DICTATION_POLL_INTERVAL_MS = 1_500;

/**
 * Download the on-device model if it isn't installed yet. Safe to call when it
 * already is — Chrome resolves immediately.
 */
export async function ensureDictationModel(lang: string = DICTATION_LANG): Promise<boolean> {
  const Recognition = getConstructor();
  if (!Recognition || typeof Recognition.install !== "function") return false;
  try {
    return await Recognition.install({ langs: [lang] });
  } catch (err) {
    console.error("[dictation] model install failed:", err);
    return false;
  }
}

export interface DictationSession {
  /** Stop listening. The `onEnd` callback fires once the engine winds down. */
  stop(): void;
  /** Stop listening and discard anything still in flight. */
  abort(): void;
}

export interface DictationCallbacks {
  /**
   * Called on every recognition update with the whole transcript so far:
   * `final` is settled text, `interim` is the tail Chrome is still revising.
   * Callers render `final + interim` and keep only `final`.
   */
  onTranscript(update: { final: string; interim: string }): void;
  onError(message: string): void;
  onEnd(): void;
}

const ERROR_MESSAGES: Record<string, string> = {
  "not-allowed": "Microphone access was blocked. Allow the microphone for this site and try again.",
  "service-not-allowed":
    "This browser refused on-device speech recognition. Dictation is unavailable here.",
  "no-speech": "Nothing was picked up from the microphone.",
  "audio-capture": "No microphone was found.",
  network: "On-device speech recognition is unavailable right now.",
  aborted: "",
};

/**
 * Open a dictation session. Callers MUST have cleared `checkDictationSupport()`
 * first — `processLocally` is set here, but a browser that ignores it is one
 * this module has already refused to run in.
 */
export function startDictation(
  callbacks: DictationCallbacks,
  lang: string = DICTATION_LANG
): DictationSession | null {
  const Recognition = getConstructor();
  if (!Recognition) {
    callbacks.onError(UNSUPPORTED_BROWSER);
    return null;
  }

  const recognition = new Recognition();
  recognition.lang = lang;
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.processLocally = true;

  // Accumulated across `onresult` events: Chrome reports each result once as
  // interim and again as final, and only replays results from `resultIndex`
  // onward, so settled text has to be kept here rather than recomputed.
  let finalText = "";

  recognition.onresult = (event) => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      if (!result) continue;
      const text = result[0]?.transcript ?? "";
      if (result.isFinal) {
        finalText += text;
      } else {
        interim += text;
      }
    }
    callbacks.onTranscript({ final: finalText, interim });
  };

  recognition.onerror = (event) => {
    const message = ERROR_MESSAGES[event.error];
    // An empty mapped string means "expected, say nothing" (a user-initiated
    // abort). Only an unmapped code falls through to the generic sentence.
    if (message === "") return;
    callbacks.onError(message ?? "Dictation stopped unexpectedly.");
  };

  recognition.onend = () => callbacks.onEnd();

  try {
    recognition.start();
  } catch (err) {
    console.error("[dictation] start failed:", err);
    callbacks.onError("Dictation could not start.");
    return null;
  }

  return {
    stop: () => {
      try {
        recognition.stop();
      } catch {
        /* already stopped */
      }
    },
    abort: () => {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        /* already stopped */
      }
    },
  };
}
