import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearReleaseCheckCache, latestReleaseUrl, releaseStatus } from "./release-check";

const release = { version: "2026.12.06.1437", repo: "BoardDrive/boarddrive" };
const env = { VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "d", VERCEL_GIT_REPO_SLUG: "bd" };
const answer = (body: unknown, ok = true) =>
  vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response);

describe("releaseStatus", () => {
  beforeEach(() => clearReleaseCheckCache());

  it("does nothing on the hosted service", async () => {
    const fetchImpl = answer({ version: "2027.01.01" });
    expect(await releaseStatus({ release: null, fetchImpl })).toEqual({ selfHosted: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports a newer release from the public repository", async () => {
    const fetchImpl = answer({ version: "2026.12.20.0800" });
    const s = await releaseStatus({ release, env, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledWith(latestReleaseUrl("BoardDrive/boarddrive"), expect.anything());
    expect(s).toEqual({
      selfHosted: true,
      current: "2026.12.06.1437",
      latest: "2026.12.20.0800",
      updateAvailable: true,
      updateUrl: "https://github.com/d/bd/actions/workflows/update-boarddrive.yml",
      setupUrl: expect.stringMatching(/^https:\/\/github\.com\/d\/bd\/new\//),
    });
    const setup = new URL(s.selfHosted ? s.setupUrl! : "");
    expect(setup.searchParams.get("filename")).toBe(".github/workflows/update-boarddrive.yml");
    expect(setup.searchParams.get("value")).toContain("https://github.com/BoardDrive/boarddrive.git main");
  });

  it("is up to date when the published version is the same or older", async () => {
    const s = await releaseStatus({ release, env, fetchImpl: answer({ version: "2026.12.06.1437" }) });
    expect(s).toMatchObject({ updateAvailable: false });
  });

  it("says nothing when GitHub cannot be read or answers nonsense", async () => {
    expect(await releaseStatus({ release, env, fetchImpl: answer({}, false) })).toMatchObject({
      latest: null,
      updateAvailable: false,
    });
    clearReleaseCheckCache();
    expect(await releaseStatus({ release, env, fetchImpl: answer({ version: "<script>" }) })).toMatchObject({
      latest: null,
    });
    clearReleaseCheckCache();
    const throwing = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(await releaseStatus({ release, env, fetchImpl: throwing as unknown as typeof fetch })).toMatchObject({
      latest: null,
    });
  });

  it("asks GitHub at most once per cache window", async () => {
    const fetchImpl = answer({ version: "2026.12.20" });
    await releaseStatus({ release, env, fetchImpl, now: 0 });
    await releaseStatus({ release, env, fetchImpl, now: 60 * 60 * 1000 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await releaseStatus({ release, env, fetchImpl, now: 7 * 60 * 60 * 1000 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
