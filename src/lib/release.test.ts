import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  RELEASE,
  compareReleaseVersions,
  isReleaseVersion,
  updateWorkflowUrl,
  UPDATE_WORKFLOW_FILE,
} from "./release";

describe("release", () => {
const ROOT = path.join(__dirname, "../..");
  // The public export rewrites RELEASE; these tests run in both copies.
  const isPublicCopy = RELEASE !== null;

  it.runIf(!isPublicCopy)("private repository: RELEASE is null and the export can rewrite it", () => {
    const src = fs.readFileSync(path.join(__dirname, "release.ts"), "utf8");
    expect(src).toContain("export const RELEASE: ReleaseInfo | null = null;");
    const exporter = fs.readFileSync(path.join(ROOT, "scripts/public-export/export.mjs"), "utf8");
    expect(exporter).toContain('"export const RELEASE: ReleaseInfo | null = null;"');
    expect(fs.existsSync(path.join(ROOT, "scripts/public-export", UPDATE_WORKFLOW_FILE))).toBe(true);
  });

  it.runIf(isPublicCopy)("public copy: release.json matches and the updater ships", () => {
    const json = JSON.parse(fs.readFileSync(path.join(ROOT, "release.json"), "utf8"));
    expect(json).toEqual(RELEASE);
    expect(isReleaseVersion(RELEASE?.version)).toBe(true);
    expect(fs.existsSync(path.join(ROOT, ".github/workflows", UPDATE_WORKFLOW_FILE))).toBe(true);
  });

  it("accepts dated versions only", () => {
    expect(isReleaseVersion("2026.12.06")).toBe(true);
    expect(isReleaseVersion("2026.12.06.1437")).toBe(true);
    expect(isReleaseVersion("v2026.12.06")).toBe(false);
    expect(isReleaseVersion("latest")).toBe(false);
    expect(isReleaseVersion(42)).toBe(false);
  });

  it("compares segment by segment, numerically", () => {
    expect(compareReleaseVersions("2026.12.06.1437", "2026.12.06.0900")).toBeGreaterThan(0);
    expect(compareReleaseVersions("2026.12.06", "2026.12.06.0001")).toBeLessThan(0);
    expect(compareReleaseVersions("2027.01.01", "2026.12.31.2359")).toBeGreaterThan(0);
    expect(compareReleaseVersions("2026.12.06", "2026.12.06")).toBe(0);
  });

  it("links to the workflow in the deployment's own GitHub repository", () => {
    expect(
      updateWorkflowUrl({
        VERCEL_GIT_PROVIDER: "github",
        VERCEL_GIT_REPO_OWNER: "lincoln-sd",
        VERCEL_GIT_REPO_SLUG: "boarddrive",
      }),
    ).toBe("https://github.com/lincoln-sd/boarddrive/actions/workflows/update-boarddrive.yml");
    expect(updateWorkflowUrl({ VERCEL_GIT_PROVIDER: "gitlab", VERCEL_GIT_REPO_OWNER: "a", VERCEL_GIT_REPO_SLUG: "b" })).toBeNull();
    expect(updateWorkflowUrl({ VERCEL_GIT_PROVIDER: "github" })).toBeNull();
    expect(
      updateWorkflowUrl({ VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "a/../x", VERCEL_GIT_REPO_SLUG: "b" }),
    ).toBeNull();
  });
});
