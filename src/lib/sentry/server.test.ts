import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the SDK, recording what the lazy capture asks of it.
const sdk = vi.hoisted(() => {
  const events: Array<{ kind: "exception" | "message"; value: unknown; level?: string; extra: Record<string, unknown>; logger?: string; hint?: unknown }> = [];
  let scopeState: { level?: string; extra: Record<string, unknown>; processors: Array<(e: Record<string, unknown>) => unknown> } = { extra: {}, processors: [] };
  const runProcessors = () => {
    const event: Record<string, unknown> = {};
    for (const p of scopeState.processors) p(event);
    return event.logger as string | undefined;
  };
  const scope = {
    setLevel: (l: string) => void (scopeState.level = l),
    setExtra: (k: string, v: unknown) => void (scopeState.extra[k] = v),
    addEventProcessor: (p: (e: Record<string, unknown>) => unknown) => void scopeState.processors.push(p),
    captureMessage: (m: string, level: string, hint: unknown) =>
      void events.push({ kind: "message", value: m, level, extra: { ...scopeState.extra }, logger: runProcessors(), hint }),
  };
  return {
    events,
    init: vi.fn(),
    loaded: vi.fn(),
    withScope: (fn: (s: typeof scope) => void) => {
      scopeState = { extra: {}, processors: [] };
      fn(scope);
    },
    captureException: (e: unknown) =>
      void events.push({ kind: "exception", value: e, level: scopeState.level, extra: { ...scopeState.extra }, logger: runProcessors() }),
    flush: vi.fn(async () => true),
    captureRequestError: vi.fn(async () => {}),
  };
});

vi.mock("@sentry/nextjs", () => {
  sdk.loaded();
  return {
    init: sdk.init,
    withScope: sdk.withScope,
    captureException: sdk.captureException,
    flush: sdk.flush,
    captureRequestError: sdk.captureRequestError,
  };
});

const DSN = "https://abc@o0.ingest.sentry.io/1";
const settle = () => new Promise((r) => setTimeout(r, 20));
const realError = console.error;
const SAFE = Symbol.for("boarddrive.safeConsole");

beforeEach(() => {
  vi.resetModules();
  sdk.events.length = 0;
  sdk.init.mockClear();
  sdk.loaded.mockClear();
  sdk.captureRequestError.mockClear();
  console.error = vi.fn();
  delete (console as unknown as Record<symbol, unknown>)[SAFE];
});

afterEach(() => {
  console.error = realError;
  delete (console as unknown as Record<symbol, unknown>)[SAFE];
  vi.unstubAllEnvs();
});

describe("lazy Sentry on the server", () => {
  it("loads nothing and wraps nothing without a DSN", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    const before = console.error;
    const { installLazyConsoleCapture, captureRequestErrorLazily } = await import("./server");
    installLazyConsoleCapture();
    expect(console.error).toBe(before);
    await captureRequestErrorLazily(new Error("x"), {} as never, {} as never);
    expect(sdk.loaded).not.toHaveBeenCalled();
  });

  it("does not load the SDK at install time, only on the first error", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);
    const { installLazyConsoleCapture } = await import("./server");
    installLazyConsoleCapture();
    await settle();
    expect(sdk.loaded).not.toHaveBeenCalled();
    console.error("[/api/x] failed:", new Error("boom"));
    await settle();
    expect(sdk.loaded).toHaveBeenCalledTimes(1);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    const opts = sdk.init.mock.calls[0][0];
    expect(opts.enableOpenTelemetrySetup).toBe(false);
    expect(opts.integrations).toBeUndefined(); // no captureConsoleIntegration: it would hook outside the safe wrapper
  });

  it("reports console.error the way captureConsoleIntegration did", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);
    const inner = console.error as ReturnType<typeof vi.fn>;
    const { installLazyConsoleCapture } = await import("./server");
    installLazyConsoleCapture();
    const err = new Error("boom");
    console.error("[/api/x] failed:", err);
    console.error("[/api/y] plain message", 42);
    await settle();
    // Still logged as before.
    expect(inner).toHaveBeenCalledWith("[/api/x] failed:", err);
    // An Error argument is the exception; otherwise the joined message, with a synthetic stack.
    expect(sdk.events).toEqual([
      { kind: "exception", value: err, level: "error", extra: { arguments: ["[/api/x] failed:", err] }, logger: "console" },
      expect.objectContaining({ kind: "message", value: "[/api/y] plain message 42", level: "error", logger: "console" }),
    ]);
    expect((sdk.events[1].hint as { syntheticException?: unknown }).syntheticException).toBeInstanceOf(Error);
    expect(sdk.flush).toHaveBeenCalled();
  });

  it("sees query errors already sanitized, because the safe console wraps outside it", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);
    const { installLazyConsoleCapture } = await import("./server");
    const { installSafeConsole } = await import("../log-safe");
    installLazyConsoleCapture(); // the order register() uses
    installSafeConsole();
    const q = Object.assign(new Error("Failed query: select 1 where email = $1\nparams: ellery@example.org"), {
      name: "DrizzleQueryError",
      query: "select 1 where email = $1",
      params: ["ellery@example.org"],
    });
    console.error("[/api/x] failed:", q);
    await settle();
    const sent = JSON.stringify(sdk.events);
    expect(sent).not.toContain("ellery@example.org");
    expect(sent).toContain("parameter withheld");
  });

  it("loads the SDK for onRequestError and passes the error through", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);
    const { captureRequestErrorLazily } = await import("./server");
    const err = new Error("render failed");
    await captureRequestErrorLazily(err, { path: "/x" } as never, { routeType: "render" } as never);
    expect(sdk.captureRequestError).toHaveBeenCalledWith(err, { path: "/x" }, { routeType: "render" });
  });
});
