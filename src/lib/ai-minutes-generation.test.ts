import { describe, expect, it } from "vitest";

import {
  describeAiGeneration,
  type AiGenerationInfo,
  type AiGenerationStatus,
} from "@/lib/ai-minutes-generation";

const job = (
  status: AiGenerationStatus,
  overrides: Partial<AiGenerationInfo> = {}
): AiGenerationInfo => ({
  jobId: "new-job",
  status,
  createdAt: "2026-08-20T15:00:00.000Z",
  errorMessage: null,
  ...overrides,
});

describe("describeAiGeneration", () => {
  it("is idle when the meeting has never been generated", () => {
    expect(describeAiGeneration(null, null)).toEqual({
      state: "idle",
      shouldPoll: false,
    });
  });

  it("is idle when the newest run is the one on screen", () => {
    const latest = job("COMPLETED", { jobId: "shown" });
    expect(describeAiGeneration(latest, "shown")).toEqual({
      state: "idle",
      shouldPoll: false,
    });
  });

  it("reports a first run as generating", () => {
    expect(describeAiGeneration(job("PENDING"), null)).toEqual({
      state: "generating",
      shouldPoll: true,
      startedAt: "2026-08-20T15:00:00.000Z",
      step: null,
      inputType: null,
    });
  });

  it("carries the step and source for the status line", () => {
    const view = describeAiGeneration(
      job("PROCESSING", { step: "writing:2/11:9/37", inputType: "previous" }),
      null,
    );
    expect(view).toMatchObject({ state: "generating", step: "writing:2/11:9/37", inputType: "previous" });
  });

  // The reported bug: a regeneration was in flight and the page kept
  // presenting the previous run as the current one.
  it("reports a run started after the displayed output as regenerating", () => {
    for (const status of ["PENDING", "PROCESSING"] as const) {
      expect(describeAiGeneration(job(status), "old-job")).toEqual({
        state: "regenerating",
        shouldPoll: true,
        startedAt: "2026-08-20T15:00:00.000Z",
        step: null,
        inputType: null,
      });
    }
  });

  it("surfaces a failed newest run instead of leaving the old one looking current", () => {
    const latest = job("FAILED", { errorMessage: "Transcript was empty" });
    expect(describeAiGeneration(latest, "old-job")).toEqual({
      state: "failed",
      shouldPoll: false,
      message: "Transcript was empty",
    });
  });

  it("tolerates a failed run with no recorded message", () => {
    expect(describeAiGeneration(job("FAILED"), null)).toEqual({
      state: "failed",
      shouldPoll: false,
      message: null,
    });
  });

  // The same response carries the newest completed run's minutes, so there is
  // nothing left to wait for.
  it("stops polling once a newer run completes", () => {
    expect(describeAiGeneration(job("COMPLETED"), "old-job")).toEqual({
      state: "idle",
      shouldPoll: false,
    });
  });
});
