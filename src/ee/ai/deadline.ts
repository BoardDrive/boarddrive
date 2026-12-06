/**
 * Time budgets for long-running AI work.
 *
 * Serverless functions have a hard wall (`maxDuration`). When work runs past
 * it the platform kills the invocation mid-call: no catch block runs, no job
 * row is updated, no failure email goes out. The requester simply never hears
 * back and the job sits in PROCESSING forever.
 *
 * The fix is to give the work a budget slightly SHORTER than the platform's,
 * so we fail ourselves — loudly, with a message and an email — instead of
 * being killed. `Deadline` tracks that budget and hands each step the slice it
 * is allowed to use; `withTimeout` bounds a promise that has no cancellation
 * of its own.
 */

/** Thrown when a step ran out of its slice of the budget. */
export class AiTimeoutError extends Error {
  /** `deadline` = overall budget spent; `stall` = stream went quiet. */
  readonly kind: "deadline" | "stall";

  constructor(message: string, kind: "deadline" | "stall" = "deadline") {
    super(message);
    this.name = "AiTimeoutError";
    this.kind = kind;
  }
}

export class Deadline {
  private readonly expiresAt: number;
  private readonly startedAt: number;

  constructor(budgetMs: number) {
    this.startedAt = Date.now();
    this.expiresAt = this.startedAt + budgetMs;
  }

  remainingMs(): number {
    return Math.max(0, this.expiresAt - Date.now());
  }

  elapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  expired(): boolean {
    return this.remainingMs() <= 0;
  }

  /**
   * How long the next step may run: whatever is left, minus what later steps
   * still need (`reserveMs`), capped at `capMs`. Can return <= 0, which the
   * caller should treat as "no time for this step".
   */
  budgetFor(capMs: number, reserveMs = 0): number {
    return Math.min(capMs, this.remainingMs() - reserveMs);
  }
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Bound a promise that cannot be cancelled (a `fetch` with no signal, a
 * third-party SDK call). The underlying work keeps running — we stop waiting
 * on it, which is enough when the outcome is to fail the job anyway.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  if (timeoutMs <= 0) {
    throw new AiTimeoutError(`${label} skipped — no time left in the processing budget`);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new AiTimeoutError(`${label} timed out after ${formatSeconds(timeoutMs)}`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
