import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { UPDATER_WORKFLOW_TEMPLATE, updaterWorkflow } from "./updater-workflow";

const YML = path.join(process.cwd(), "scripts/public-export/update-boarddrive.yml");

describe("updater workflow text", () => {
  // The export ships the .yml; the app ships this string. They must agree.
  it.runIf(fs.existsSync(YML))("matches scripts/public-export/update-boarddrive.yml", () => {
    expect(UPDATER_WORKFLOW_TEMPLATE).toBe(fs.readFileSync(YML, "utf8"));
  });

  it("names the public repository", () => {
    const text = updaterWorkflow("BoardDrive/boarddrive");
    expect(text).toContain("https://github.com/BoardDrive/boarddrive.git main");
    expect(text).not.toContain("{{PUBLIC_REPO}}");
  });
});

describe("release.json", () => {
  // A deployed copy's update check reads release.json from the public repo's
  // main branch. The blanket *.json ignore once kept it out of every release,
  // so the check found nothing and no copy was ever told about an update.
  it("is not ignored by git", () => {
    let ignored = true;
    try {
      execFileSync("git", ["check-ignore", "-q", "release.json"], { stdio: "ignore" });
    } catch {
      ignored = false;
    }
    expect(ignored).toBe(false);
  });
});
