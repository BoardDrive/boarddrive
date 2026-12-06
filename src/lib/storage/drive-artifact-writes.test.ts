import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

/**
 * Every writer that puts a GENERATED artifact into a district's Drive must ask
 * driveWritesEnabled() first.
 *
 * The upload paths have always honoured `fileWritesTo` — `resolveUploadMode`
 * for attachments, an explicit branch in the minutes route — but the artifact
 * writers gated on `meeting.driveFolderId` instead, or on nothing at all. A
 * folder id records where a meeting's files went in the past; it says nothing
 * about where the district writes today. So a district that disconnected Drive
 * kept having agenda PDFs and summaries written into it on every publish, and
 * the summary writer fell back to the Drive ROOT for meetings with no folder
 * — writing there even for districts that never connected one.
 *
 * A source-level assertion, like drive-connect-gate.test.ts and for the same
 * reason: what needs guarding is that the call is PRESENT in each path, and a
 * fourth artifact writer added without it is the failure this is here to catch.
 *
 * Deliberately NOT in this list: src/ee/workflows/podcast-audio.ts. Its Drive
 * file is the only copy of the audio — /api/meetings/[id]/podcast-audio streams
 * it straight back out of Drive — so gating its write would not redirect the
 * podcast anywhere, it would break the feature. It needs a hosted destination
 * before it can join this list.
 */
const ARTIFACT_WRITERS = [
  "src/lib/pdf/publish-agenda-artifact.ts",
  "src/ee/workflows/meeting-summary.ts",
];

describe("Drive artifact writers honour fileWritesTo", () => {
  it.each(ARTIFACT_WRITERS)("%s calls driveWritesEnabled", (file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source).toContain("driveWritesEnabled");
  });

  it.each(ARTIFACT_WRITERS)("%s gates before it uploads", (file) => {
    // Ordering matters twice over: building a PDF only to discard it wastes
    // the render, and a gate placed after the upload gates nothing.
    const source = readFileSync(join(process.cwd(), file), "utf8");
    const gate = source.indexOf("driveWritesEnabled");
    const upload = source.indexOf("uploadFile(");
    // Both must be PRESENT — comparing raw indexOf results would pass on a
    // -1, so deleting the gate entirely would satisfy "the gate comes first".
    expect(gate).toBeGreaterThan(-1);
    expect(upload).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(upload);
  });

  it("podcast audio is still excluded, and still reads its bytes from Drive", () => {
    // If this ever fails, podcast audio has gained a hosted path and should be
    // added to ARTIFACT_WRITERS above rather than having this test relaxed.
    const serve = readFileSync(
      join(process.cwd(), "src/app/api/meetings/[id]/podcast-audio/route.ts"),
      "utf8"
    );
    expect(serve).toContain("podcastAudioDriveId");
  });
});
