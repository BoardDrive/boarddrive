import { describe, expect, it } from "vitest";
import {
  BOARD_PREP_STALE_AFTER_MS,
  BOARD_PREP_STEPS,
  deriveBoardPrepStatus,
  type BoardPrepInput,
} from "./board-prep-state";

const NOW = new Date("2026-10-08T15:00:00Z").getTime();
const minutesAgo = (m: number) => new Date(NOW - m * 60_000);

const item = (over: Partial<BoardPrepInput["sections"][0]["items"][0]> = {}) => ({
  isPrivate: false,
  itemSummary: null as string | null,
  recommendedActionType: "MOTION" as const,
  attachments: [{}],
  ...over,
});

function input(over: Partial<BoardPrepInput> = {}): BoardPrepInput {
  return {
    meeting: { aiSummaryVisibleToBoard: false, podcastAudioVisibleToBoard: false, podcastAudioDriveId: null },
    sections: [
      {
        isPrivate: false,
        items: [
          item({ itemSummary: "<p>Done</p>" }),
          item(),
          item({ attachments: [] }), // nothing attached: not recommended
          item({ recommendedActionType: "ROLL_CALL" }), // roll call: not recommended
          item({ isPrivate: true }), // closed session: not recommended
        ],
      },
      { isPrivate: true, items: [item({ itemSummary: "<p>Closed</p>" })] },
    ],
    prepJob: undefined,
    podcastJob: undefined,
    now: NOW,
    ...over,
  };
}

const prepJob = (over: Partial<NonNullable<BoardPrepInput["prepJob"]>> = {}) => ({
  status: "PROCESSING",
  step: BOARD_PREP_STEPS.summaries,
  payload: JSON.stringify({ podcast: true }),
  createdAt: minutesAgo(2),
  startedAt: minutesAgo(2),
  ...over,
});

describe("deriveBoardPrepStatus: the recommendation rule", () => {
  const long = `<p>${Array.from({ length: 25 }, (_, i) => `word${i}`).join(" ")}</p>`;
  const run = (items: ReturnType<typeof item>[]) =>
    deriveBoardPrepStatus(input({ sections: [{ isPrivate: false, items }] })).summaries;

  it("counts an item with no attachment but a long Private note or description", () => {
    const s = run([
      item({ attachments: [], aiSummary: long }),
      item({ attachments: [], description: long }),
      item({ attachments: [], description: "<p>too short</p>" }),
    ]);
    expect(s.recommended).toBe(2);
  });

  it("still never counts a roll call, however long its description", () => {
    expect(run([item({ recommendedActionType: "ROLL_CALL", description: long })]).recommended).toBe(0);
  });
});

describe("deriveBoardPrepStatus: summaries", () => {
  it("counts only what the run would fill, but the PDF counts everything summarized", () => {
    const { summaries } = deriveBoardPrepStatus(input());
    expect(summaries.recommended).toBe(2);
    expect(summaries.recommendedDone).toBe(1);
    expect(summaries.withSummary).toBe(2); // includes the closed-session one
    expect(summaries.running).toBe(false);
  });

  it("is running while the run is in its summaries phase", () => {
    expect(deriveBoardPrepStatus(input({ prepJob: prepJob() })).summaries.running).toBe(true);
    expect(
      deriveBoardPrepStatus(input({ prepJob: prepJob({ status: "PENDING", startedAt: null }) }))
        .summaries.running
    ).toBe(true);
  });

  it("unlocks once the run moves on to the podcast", () => {
    const s = deriveBoardPrepStatus(input({ prepJob: prepJob({ step: BOARD_PREP_STEPS.podcast }) }));
    expect(s.summaries.running).toBe(false);
  });

  it("treats a run older than the cut-off as dead, so a crash can't lock the box forever", () => {
    const stale = prepJob({ startedAt: new Date(NOW - BOARD_PREP_STALE_AFTER_MS - 1) });
    expect(deriveBoardPrepStatus(input({ prepJob: stale })).summaries.running).toBe(false);
  });

  it("reports a failed run, and not a finished one", () => {
    expect(
      deriveBoardPrepStatus(input({ prepJob: prepJob({ status: "FAILED" }) })).summaries.lastRunFailed
    ).toBe(true);
    expect(
      deriveBoardPrepStatus(input({ prepJob: prepJob({ status: "COMPLETED" }) })).summaries
        .lastRunFailed
    ).toBe(false);
  });

  it("does not count an empty editor value as a summary", () => {
    const s = deriveBoardPrepStatus(
      input({ sections: [{ isPrivate: false, items: [item({ itemSummary: "<p>&nbsp;</p>" })] }] })
    );
    expect(s.summaries.recommendedDone).toBe(0);
    expect(s.summaries.withSummary).toBe(0);
  });
});

describe("deriveBoardPrepStatus: podcast", () => {
  it("is queued while a prep run that includes the podcast is still on summaries", () => {
    expect(deriveBoardPrepStatus(input({ prepJob: prepJob() })).podcast.running).toBe("queued");
  });

  it("is not queued when the run excludes the podcast (Generate missing summaries)", () => {
    const run = prepJob({ payload: JSON.stringify({ podcast: false }) });
    expect(deriveBoardPrepStatus(input({ prepJob: run })).podcast.running).toBe(null);
  });

  it("is not queued when audio already exists — the run keeps existing audio", () => {
    const s = deriveBoardPrepStatus(
      input({
        prepJob: prepJob(),
        meeting: { aiSummaryVisibleToBoard: false, podcastAudioVisibleToBoard: false, podcastAudioDriveId: "f1" },
      })
    );
    expect(s.podcast.running).toBe(null);
  });

  it("names the podcast step its own job is on", () => {
    const job = (step: string) => ({ status: "PROCESSING", step, createdAt: minutesAgo(1), startedAt: minutesAgo(1) });
    expect(deriveBoardPrepStatus(input({ podcastJob: job("script") })).podcast.running).toBe("script");
    expect(deriveBoardPrepStatus(input({ podcastJob: job("audio") })).podcast.running).toBe("audio");
  });

  it("reports a failed podcast only when nothing is running", () => {
    const failed = { status: "FAILED", step: "audio", createdAt: minutesAgo(5), startedAt: minutesAgo(5) };
    expect(deriveBoardPrepStatus(input({ podcastJob: failed })).podcast.failed).toBe(true);
    expect(
      deriveBoardPrepStatus(input({ podcastJob: failed, prepJob: prepJob() })).podcast.failed
    ).toBe(false);
  });

  it("survives a malformed job payload", () => {
    const s = deriveBoardPrepStatus(input({ prepJob: prepJob({ payload: "not json" }) }));
    expect(s.podcast.running).toBe(null);
    expect(s.summaries.running).toBe(true);
  });
});
