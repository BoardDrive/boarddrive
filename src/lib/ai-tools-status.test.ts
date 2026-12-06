import { describe, expect, it } from "vitest";

import {
  describePodcastStatus,
  describeReviewStatus,
  describeSummaryStatus,
  EMPTY_PODCAST_STATUS,
  type PodcastStatus,
  type SummaryStatus,
} from "./ai-tools-status";

function status(over: Partial<PodcastStatus>): PodcastStatus {
  return { ...EMPTY_PODCAST_STATUS, ...over };
}

describe("describePodcastStatus", () => {
  it("says nothing before the podcast has been started", () => {
    // The row then falls back to its standing description rather than
    // instructing a district that has never used the feature.
    expect(describePodcastStatus(EMPTY_PODCAST_STATUS)).toBeNull();
    expect(describePodcastStatus(null)).toBeNull();
  });

  it("points at audio once a script exists", () => {
    expect(describePodcastStatus(status({ hasScript: true }))).toBe(
      "Script ready — generate audio"
    );
  });

  it("points at the board switch once audio exists", () => {
    expect(
      describePodcastStatus(status({ hasScript: true, hasAudio: true }))
    ).toBe("Audio ready — share it below");
  });

  it("reports completion with the date once the board can hear it", () => {
    const got = describePodcastStatus(
      status({
        hasScript: true,
        hasAudio: true,
        visibleToBoard: true,
        lastActionAt: "2026-08-18T14:00:00Z",
      })
    );
    expect(got).toMatch(/^Shared with the board · Aug 1[89]$/);
  });

  it("reports completion without a date when none was recorded", () => {
    expect(
      describePodcastStatus(
        status({ hasScript: true, hasAudio: true, visibleToBoard: true })
      )
    ).toBe("Shared with the board");
  });

  it("lets a run in flight outrank every settled state", () => {
    expect(
      describePodcastStatus(
        status({ hasScript: true, hasAudio: true, visibleToBoard: true, running: "audio" })
      )
    ).toBe("Generating audio now…");
    expect(describePodcastStatus(status({ running: "script" }))).toBe(
      "Writing the script now…"
    );
  });

  it("lets a failure outrank the next-step advice", () => {
    // "Generate audio" is unhelpful when generating audio is what just failed.
    expect(
      describePodcastStatus(status({ hasScript: true, failed: "audio" }))
    ).toBe("Audio run failed — try again");
    expect(describePodcastStatus(status({ failed: "script" }))).toBe(
      "Script run failed — try again"
    );
  });

  it("ignores an unparseable timestamp rather than printing it", () => {
    expect(
      describePodcastStatus(
        status({
          hasScript: true,
          hasAudio: true,
          visibleToBoard: true,
          lastActionAt: "not a date",
        })
      )
    ).toBe("Shared with the board");
  });
});

describe("describeReviewStatus", () => {
  it("reports the last run", () => {
    expect(describeReviewStatus({ lastRunAt: "2026-08-05T12:00:00Z" })).toMatch(
      /^Last run Aug [45]$/
    );
  });

  it("says nothing when it has never been run", () => {
    expect(describeReviewStatus({ lastRunAt: null })).toBeNull();
    expect(describeReviewStatus(null)).toBeNull();
  });
});

function summaries(over: Partial<SummaryStatus>): SummaryStatus {
  return { withSummary: 0, total: 40, visibleToBoard: false, ...over };
}

describe("describeSummaryStatus", () => {
  it("counts covered items against the whole agenda", () => {
    expect(describeSummaryStatus(summaries({ withSummary: 12 }))).toBe(
      "Summaries on 12 of 40 items"
    );
  });

  it("says so plainly once every item is covered", () => {
    expect(describeSummaryStatus(summaries({ withSummary: 40 }))).toBe(
      "Summaries on all 40 items"
    );
  });

  it("says nothing before any summary exists", () => {
    expect(describeSummaryStatus(summaries({}))).toBeNull();
  });

  it("says nothing on an agenda with no items at all", () => {
    expect(describeSummaryStatus(summaries({ total: 0 }))).toBeNull();
  });
});
