/**
 * When a document viewer's load counts as stalled.
 *
 * The viewer shows a loading cover until the file renders or fails. Nothing
 * guaranteed either would ever happen, so a request that hung left the reader
 * on a cover with no way out (it sits over the toolbar's Download and Close).
 * The rule: a load is stalled once `LOAD_STALL_MS` pass with no sign of life —
 * no bytes arriving and no render. Each progress report re-arms the timer, so a
 * large file still downloading on a slow connection never counts; a stalled
 * load that starts moving again stops being stalled.
 *
 * Pure (timer functions injectable) so it can be tested with fake timers.
 */

export const LOAD_STALL_MS = 15_000;

export class StallTimer {
  private handle: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onStall: () => void,
    private readonly ms: number = LOAD_STALL_MS,
  ) {}

  /** Arms the timer; also what each progress report calls to re-arm it. */
  start(): void {
    this.stop();
    this.handle = setTimeout(() => {
      this.handle = null;
      this.onStall();
    }, this.ms);
  }

  /**
   * Progress arrived: the load is alive, so the clock starts over. Also after
   * the timer has fired — a stalled load that resumed is watched again.
   */
  progress(): void {
    this.start();
  }

  /** Ready, failed or unmounted. */
  stop(): void {
    if (this.handle !== null) clearTimeout(this.handle);
    this.handle = null;
  }
}

/** How far a stalled load got: what tells a dead request from a dead render. */
export type StallPhase = "no-bytes" | "partial" | "all-bytes-no-render";

export function stallPhase(progress: { loaded: number; total: number | null } | null): StallPhase {
  if (!progress || progress.loaded <= 0) return "no-bytes";
  if (progress.total !== null && progress.total > 0 && progress.loaded >= progress.total) {
    return "all-bytes-no-render";
  }
  return "partial";
}
