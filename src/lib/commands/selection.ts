/**
 * Which rows of a proposed plan are actually going to run.
 *
 * The panel shows a plan as numbered rows and then sends `steps` to
 * /api/commands/execute. A reader who asked for four meetings and wants three
 * of them should not have to retype the sentence, so each row can be unticked
 * — and the steps that cross the wire are narrowed to match before anything is
 * written. Nothing here decides permission: the executor re-derives every
 * answer, exactly as it does for a plan nobody touched.
 *
 * Client-safe and pure, so the arithmetic that decides what gets created is
 * testable without a browser.
 */
import { createMeetingSummary, formatFullDate } from "./resolve";
import type { PlanStep } from "./types";

/** One line of a plan, and where it came from. */
export interface PlanRow {
  /** Stable across re-renders; also the identity a tick is remembered by. */
  key: string;
  text: string;
  /** The step this row belongs to. */
  stepIndex: number;
  /** Set when the row is one date of a step that creates several meetings. */
  date?: string;
}

/**
 * A plan, as rows.
 *
 * One row per action, in the order they run — and one row per DATE when a
 * single step creates several meetings, because "4 meetings" is the thing the
 * reader has to check against their own sentence and a paragraph listing four
 * dates is not something anyone counts. It is also the granularity a tick has
 * to work at: dropping one of those dates is the obvious edit to want.
 */
export function planRows(steps: readonly PlanStep[]): PlanRow[] {
  if (steps.length === 1) {
    const dates = steps[0].args.dates;
    if (dates && dates.length > 1) {
      const title = steps[0].args.title ?? "meeting";
      return dates.map((d) => ({
        key: `d:${d}`,
        stepIndex: 0,
        date: d,
        text: `Create **${title}** on ${formatFullDate(d)}`,
      }));
    }
  }
  return steps.map((s, i) => ({ key: `s:${i}`, stepIndex: i, text: s.summary }));
}

/** True when the rows are the dates of one create-several-meetings step. */
function isDateRows(rows: readonly PlanRow[]): boolean {
  return rows.length > 0 && rows.every((r) => r.date !== undefined);
}

/**
 * Every row that will not run: the ones the reader unticked, plus the ones
 * that cannot survive without them.
 *
 * A step that hangs off a meeting an earlier step creates (`meetingFromStep`)
 * has nothing to attach to once that step is gone. The executor already
 * refuses such a step at run time; skipping it here means the card says so
 * before the button is pressed rather than reporting it as a failure after.
 */
export function skippedRowKeys(
  rows: readonly PlanRow[],
  steps: readonly PlanStep[],
  unticked: ReadonlySet<string>
): Set<string> {
  const skipped = new Set<string>(rows.filter((r) => unticked.has(r.key)).map((r) => r.key));
  if (isDateRows(rows)) return skipped;

  // Dependencies only ever point backwards, so one forward pass settles it.
  const droppedSteps = new Set(
    rows.filter((r) => skipped.has(r.key)).map((r) => r.stepIndex)
  );
  for (const row of rows) {
    const from = steps[row.stepIndex]?.args.meetingFromStep;
    if (typeof from === "number" && droppedSteps.has(from)) {
      skipped.add(row.key);
      droppedSteps.add(row.stepIndex);
    }
  }
  return skipped;
}

/**
 * The plan as narrowed by the ticks, ready to send.
 *
 * Two shapes, because the rows have two meanings. Date rows narrow the one
 * step's `dates`; step rows drop whole steps — and dropping a step renumbers
 * the ones after it, so `meetingFromStep` is remapped to where its target
 * actually ended up. Sending a stale index would point at a different step.
 */
export function stepsForSelection(
  steps: readonly PlanStep[],
  rows: readonly PlanRow[],
  skipped: ReadonlySet<string>
): PlanStep[] {
  const kept = rows.filter((r) => !skipped.has(r.key));
  if (kept.length === 0) return [];

  if (isDateRows(rows)) {
    const step = steps[0];
    const dates = kept.map((r) => r.date as string);
    if (dates.length === steps[0].args.dates?.length) return [...steps];
    const args = { ...step.args, dates };
    return [
      {
        ...step,
        args,
        // The sentence has to describe the meetings that are left, not the
        // ones that were proposed — this summary is what a failure reports.
        summary:
          args.title && args.time && args.location
            ? createMeetingSummary({
                title: args.title,
                dates,
                time: args.time,
                location: args.location,
              })
            : step.summary,
      },
    ];
  }

  const keptSteps = kept.map((r) => r.stepIndex);
  const newIndex = new Map(keptSteps.map((original, i) => [original, i]));
  return keptSteps.map((original) => {
    const step = steps[original];
    const from = step.args.meetingFromStep;
    if (typeof from !== "number") return step;
    const remapped = newIndex.get(from);
    // A dependent whose target was dropped is already skipped, so this is
    // always a hit; the fallback keeps a corrupt plan from silently pointing
    // somewhere else.
    if (remapped === undefined) return step;
    return { ...step, args: { ...step.args, meetingFromStep: remapped } };
  });
}

/**
 * What the confirm button should say once rows have been unticked.
 *
 * The server's label ("Create 4 meetings") is the truth for an untouched
 * plan and a lie for a narrowed one, so it is only kept while nothing is
 * skipped.
 */
export function confirmLabelFor(
  rows: readonly PlanRow[],
  skipped: ReadonlySet<string>,
  serverLabel: string
): string {
  const kept = rows.length - rows.filter((r) => skipped.has(r.key)).length;
  if (kept === rows.length) return serverLabel;
  if (kept === 0) return serverLabel;
  if (isDateRows(rows)) {
    return kept === 1 ? "Create meeting" : `Create ${kept} meetings`;
  }
  return kept === 1 ? "Do the 1 step" : `Do the ${kept} steps`;
}
