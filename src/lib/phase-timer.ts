/**
 * Per-phase wall-clock timing for one request, logged as a single line.
 *
 * Built for the attachment ingest path, where the question "why did this
 * upload take 11 seconds?" could not be answered from the logs: the model call
 * logged its own duration (about 1.5s) and nothing else did. One line per
 * request with every phase in it makes the rest of the time attributable.
 *
 * `lap()` closes a sequential phase (time since the previous lap). `measure()`
 * times a promise on its own clock, for phases that run concurrently with
 * others — their durations overlap and are not meant to sum to the total.
 */

/**
 * Module scope lives as long as the server instance, so this counts requests
 * served by this instance. `1` on a request means it paid the cold start.
 */
let instanceRequests = 0;
let lastWarmUpAt: number | null = null;

/**
 * Called by a warm-up handler so the next real request can report its age.
 * Counts as a request on this instance, so the upload that follows reads as
 * warm — which is the point of having warmed it.
 */
export function recordWarmUp(): { cold: boolean } {
  instanceRequests++;
  lastWarmUpAt = Date.now();
  return { cold: instanceRequests === 1 };
}

export class PhaseTimer {
  private readonly startedAt = performance.now();
  private lastLapAt = this.startedAt;
  private readonly phases: [string, number][] = [];
  private readonly instanceRequest = ++instanceRequests;
  private readonly warmUpAgeMs = lastWarmUpAt === null ? null : Date.now() - lastWarmUpAt;

  constructor(private readonly logTag: string) {}

  lap(name: string): void {
    const now = performance.now();
    this.phases.push([name, now - this.lastLapAt]);
    this.lastLapAt = now;
  }

  async measure<T>(name: string, work: Promise<T>): Promise<T> {
    const start = performance.now();
    try {
      return await work;
    } finally {
      this.phases.push([name, performance.now() - start]);
    }
  }

  /** Emit the line. `outcome` is a short label such as the response status. */
  log(outcome: string): void {
    const total = Math.round(performance.now() - this.startedAt);
    const parts = this.phases.map(([name, ms]) => `${name}=${Math.round(ms)}`).join(" ");
    const instance =
      this.instanceRequest === 1 ? "cold" : `warm#${this.instanceRequest}`;
    const warm =
      this.warmUpAgeMs === null ? "none" : `${Math.round(this.warmUpAgeMs / 1000)}s ago`;
    console.log(
      `${this.logTag} timing ${outcome} total=${total}ms instance=${instance} warmup=${warm} | ${parts}`
    );
  }
}
