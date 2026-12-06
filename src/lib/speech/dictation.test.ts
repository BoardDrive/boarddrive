import { afterEach, describe, expect, it, vi } from "vitest";
import { osDictationHint, prepareDictation, probeDictation } from "./dictation";

/**
 * Telling "never going to work here" apart from "not ready yet".
 *
 * These four states used to be one boolean, and the collapse produced a real
 * bug: a district on Linux — where Chrome's SODA component never installs, the
 * same reason Live Caption has never worked there — was told the model "could
 * not be installed", which reads like something worth retrying forever. A
 * genuine first-run download hit the identical message and then quietly
 * succeeded seconds later with nothing to tell the user so.
 *
 * The platform that actually breaks cannot be reproduced in CI, so these cases
 * stand in for it: what matters is that each answer Chrome can give maps to a
 * distinct, honest outcome.
 */

type Availability = "available" | "downloadable" | "downloading" | "unavailable";

interface StubOptions {
  /** Availability answers, consumed in order; the last one repeats. */
  answers?: Availability[];
  /** Omit the on-device statics entirely — an older Chrome, or WebKit. */
  withoutOnDeviceApi?: boolean;
  install?: () => Promise<boolean>;
}

function stubSpeech({ answers, withoutOnDeviceApi, install }: StubOptions) {
  const queue = [...(answers ?? [])];
  const Recognition = function () {} as unknown as Record<string, unknown>;
  if (!withoutOnDeviceApi) {
    Recognition.available = vi.fn(async () =>
      queue.length > 1 ? queue.shift()! : queue[0]
    );
    Recognition.install = vi.fn(install ?? (async () => true));
  }
  (globalThis as { window?: unknown }).window = { SpeechRecognition: Recognition };
  return Recognition;
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  vi.restoreAllMocks();
});

describe("probeDictation", () => {
  it("is unsupported with no Web Speech API at all", async () => {
    // Firefox: speech recognition sits behind a pref that has never shipped
    // on, so the constructor is simply absent.
    (globalThis as { window?: unknown }).window = {};
    const result = await probeDictation();
    expect(result.state).toBe("unsupported");
    if (result.state !== "unsupported") throw new Error("unreachable");
    expect(result.reason).toMatch(/Firefox/);
  });

  it("refuses a browser whose Web Speech API has no on-device support", async () => {
    // Every iOS browser, Chrome for iOS included, is WebKit underneath.
    // `webkitSpeechRecognition` may well exist there — and routes audio to a
    // speech service. Its presence must never be read as support.
    stubSpeech({ withoutOnDeviceApi: true });
    const result = await probeDictation();
    expect(result.state).toBe("unsupported");
    if (result.state !== "unsupported") throw new Error("unreachable");
    expect(result.reason).toMatch(/your own device/i);
  });

  it("is unsupported — not merely failed — when Chrome answers unavailable", async () => {
    stubSpeech({ answers: ["unavailable"] });
    const result = await probeDictation();
    expect(result.state).toBe("unsupported");
    if (result.state !== "unsupported") throw new Error("unreachable");
    // The message has to name where it does work, so a Linux user stops
    // retrying something that will never succeed.
    expect(result.reason).toMatch(/Windows, macOS and ChromeOS/);
  });

  it("is ready when the model is installed", async () => {
    stubSpeech({ answers: ["available"] });
    expect(await probeDictation()).toEqual({ state: "ready" });
  });

  it("reports a download in flight as downloading, not as a failure", async () => {
    stubSpeech({ answers: ["downloading"] });
    expect(await probeDictation()).toEqual({ state: "downloading" });
  });
});

describe("osDictationHint", () => {
  // Node exposes `navigator` as a getter-only global, so it has to be stubbed
  // rather than assigned.
  function stubPlatform(platform: string, userAgent = "") {
    vi.stubGlobal("navigator", { userAgentData: { platform }, platform, userAgent });
  }
  afterEach(() => vi.unstubAllGlobals());

  it("offers a Windows user both routes in", () => {
    stubPlatform("Windows");
    const hint = osDictationHint();
    expect(hint).toMatch(/Voice Access/);
    expect(hint).toMatch(/Win \+ H/);
  });

  it("points an iPad at the keyboard microphone", () => {
    stubPlatform("iOS", "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)");
    expect(osDictationHint()).toMatch(/microphone on your keyboard/i);
  });

  it("falls back to something true everywhere", () => {
    stubPlatform("Unknown OS");
    expect(osDictationHint()).toMatch(/your device's own dictation|just type/i);
  });
});

describe("prepareDictation", () => {
  it("installs a downloadable model and re-probes to ready", async () => {
    const Recognition = stubSpeech({ answers: ["downloadable", "available"] });
    const result = await prepareDictation(undefined, undefined, 5_000);
    expect(result).toEqual({ state: "ready" });
    expect(Recognition.install).toHaveBeenCalled();
  });

  it("gives up on a download that never lands, and names why", async () => {
    // A `downloading` state is known to hang indefinitely on some builds. The
    // timeout is what stops that becoming a spinner nobody escapes.
    //
    // This is the branch desktop Linux actually reaches — Chrome there answers
    // `downloadable`, not `unavailable`, so it never takes the early exit and
    // instead downloads forever. So the message has to carry the platform
    // truth, or the user is invited to retry something that cannot succeed.
    stubSpeech({ answers: ["downloading"] });
    const result = await prepareDictation(undefined, undefined, 0);
    expect(result.state).toBe("failed");
    if (result.state !== "failed") throw new Error("unreachable");
    expect(result.reason).toMatch(/Windows, macOS and ChromeOS/);
    expect(result.reason).toMatch(/Linux/);
  });

  it("names the platform when the state never advances past downloadable", async () => {
    // The exact shape desktop Linux produces: available() says `downloadable`,
    // install() refuses, and a re-probe still says `downloadable`. Before this
    // it produced "trying again sometimes clears it" — an invitation to retry
    // something that cannot succeed.
    stubSpeech({ answers: ["downloadable"], install: async () => false });
    const result = await prepareDictation(undefined, undefined, 0);
    expect(result.state).toBe("failed");
    if (result.state !== "failed") throw new Error("unreachable");
    expect(result.reason).toMatch(/Windows, macOS and ChromeOS/);
  });

  it("does not attempt an install on an unsupported platform", async () => {
    const Recognition = stubSpeech({ answers: ["unavailable"] });
    const result = await prepareDictation(undefined, undefined, 5_000);
    expect(result.state).toBe("unsupported");
    expect(Recognition.install).not.toHaveBeenCalled();
  });

  it("reports progress while it works", async () => {
    stubSpeech({ answers: ["downloadable", "available"] });
    const seen: string[] = [];
    await prepareDictation(undefined, (r) => seen.push(r.state), 5_000);
    expect(seen).toContain("downloading");
  });
});
