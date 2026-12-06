import { describe, expect, it } from "vitest";
import {
  MINUTES_JOB_ABANDONED_AFTER_MS,
  isAbandonedMinutesJob,
  minutesJobRunner,
} from "@/lib/minutes-job-staleness";

const now = new Date("2026-10-08T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const old = ago(MINUTES_JOB_ABANDONED_AFTER_MS + 1);
const singlePass = JSON.stringify({ inputType: "audio", runner: "single-pass" });
const segmented = JSON.stringify({ inputType: "audio", runner: "segmented" });

describe("isAbandonedMinutesJob", () => {
  it("declares an over-age single-pass job dead", () => {
    expect(isAbandonedMinutesJob({ status: "PROCESSING", createdAt: old, payload: singlePass }, now)).toBe(true);
    expect(isAbandonedMinutesJob({ status: "PENDING", createdAt: old, payload: singlePass }, now)).toBe(true);
  });

  it("leaves a job inside one invocation's budget alone", () => {
    const recent = ago(MINUTES_JOB_ABANDONED_AFTER_MS - 1);
    expect(isAbandonedMinutesJob({ status: "PROCESSING", createdAt: recent, payload: singlePass }, now)).toBe(false);
  });

  it("never times out a durable segmented run", () => {
    expect(isAbandonedMinutesJob({ status: "PROCESSING", createdAt: old, payload: segmented }, now)).toBe(false);
  });

  it("treats rows written before the runner field as single-pass", () => {
    // The job that prompted this: an OOM-killed run, PROCESSING for days.
    const legacy = JSON.stringify({ inputType: "audio", detailLevel: "summary" });
    expect(isAbandonedMinutesJob({ status: "PROCESSING", createdAt: old, payload: legacy }, now)).toBe(true);
    expect(minutesJobRunner("not json")).toBe("single-pass");
  });

  it("ignores finished jobs", () => {
    for (const status of ["COMPLETED", "FAILED"]) {
      expect(isAbandonedMinutesJob({ status, createdAt: old, payload: singlePass }, now)).toBe(false);
    }
  });

  it("matches the payload pattern the pipeline's SQL sweep excludes", () => {
    // pipeline.ts filters with notLike '%"runner":"segmented"%'; the payload
    // the route writes must contain exactly that substring.
    expect(segmented).toContain('"runner":"segmented"');
  });
});
