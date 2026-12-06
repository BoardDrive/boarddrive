import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  minutesGoogleDocTargetFrom,
  parseMinutesGoogleDocTargetRequest,
} from "./google-doc-target";

const FOLDER = "1AbCdEfGhIjKlMnOpQrStUv";

describe("parseMinutesGoogleDocTargetRequest", () => {
  it("reads no body, or no target, as no choice", () => {
    expect(parseMinutesGoogleDocTargetRequest(null)).toBeNull();
    expect(parseMinutesGoogleDocTargetRequest(undefined)).toBeNull();
    expect(parseMinutesGoogleDocTargetRequest({})).toBeNull();
  });

  it("accepts both targets, and a folder only with my-drive", () => {
    expect(parseMinutesGoogleDocTargetRequest({ target: "meeting-folder" })).toEqual({
      target: "meeting-folder",
    });
    expect(parseMinutesGoogleDocTargetRequest({ target: "my-drive" })).toEqual({ target: "my-drive" });
    expect(parseMinutesGoogleDocTargetRequest({ target: "my-drive", folderId: FOLDER })).toEqual({
      target: "my-drive",
      folderId: FOLDER,
    });
    expect(parseMinutesGoogleDocTargetRequest({ target: "meeting-folder", folderId: FOLDER })).toHaveProperty(
      "error"
    );
  });

  it("refuses junk", () => {
    expect(parseMinutesGoogleDocTargetRequest("my-drive")).toHaveProperty("error");
    expect(parseMinutesGoogleDocTargetRequest({ target: "district" })).toHaveProperty("error");
    expect(parseMinutesGoogleDocTargetRequest({ target: "my-drive", folderId: "../x" })).toHaveProperty("error");
    expect(parseMinutesGoogleDocTargetRequest({ target: "my-drive", folderId: 42 })).toHaveProperty("error");
  });
});

describe("minutesGoogleDocTargetFrom", () => {
  it("defaults to the meeting folder", () => {
    expect(minutesGoogleDocTargetFrom(null)).toBe("meeting-folder");
    expect(minutesGoogleDocTargetFrom("nonsense")).toBe("meeting-folder");
    expect(minutesGoogleDocTargetFrom("my-drive")).toBe("my-drive");
  });
});

/* ------------------------------------------------------------------ */
/*  Server half                                                        */
/* ------------------------------------------------------------------ */

const mocks = vi.hoisted(() => ({
  driveWritesEnabled: vi.fn(),
  getUserDriveAccessToken: vi.fn(),
  checkUserFolderForUpload: vi.fn(),
  grantFileAccessAsUser: vi.fn(),
  driveCredentialAvailable: vi.fn(),
  driveShareGranteeFor: vi.fn(),
  getTenantSetting: vi.fn(),
}));

vi.mock("@/lib/storage/writes-to", () => ({ driveWritesEnabled: mocks.driveWritesEnabled }));
vi.mock("@/lib/google/user-drive-token", () => ({
  getUserDriveAccessToken: mocks.getUserDriveAccessToken,
}));
vi.mock("@/lib/google/drive", () => ({
  checkUserFolderForUpload: mocks.checkUserFolderForUpload,
  grantFileAccessAsUser: mocks.grantFileAccessAsUser,
}));
vi.mock("@/lib/google/drive-credential", () => ({
  credentialForTenant: async (tenantId: string) => ({ kind: "tenant", tenantId }),
  driveCredentialAvailable: mocks.driveCredentialAvailable,
  driveShareGranteeFor: mocks.driveShareGranteeFor,
}));
vi.mock("@/lib/settings", () => ({ getTenantSetting: mocks.getTenantSetting }));

const { resolveMinutesExportTarget, shareMinutesExport, loadMinutesGoogleDocTargets } = await import(
  "./google-doc-target-server"
);

const base = { tenantId: "t1", userId: "u1", noAccountError: "connect" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.driveWritesEnabled.mockResolvedValue(true);
  mocks.getUserDriveAccessToken.mockResolvedValue("tok");
  mocks.checkUserFolderForUpload.mockResolvedValue({ ok: true, name: "Drafts" });
  mocks.grantFileAccessAsUser.mockResolvedValue(undefined);
  mocks.driveCredentialAvailable.mockResolvedValue(true);
  mocks.driveShareGranteeFor.mockResolvedValue({ email: "t1@share.example", type: "group" });
  mocks.getTenantSetting.mockResolvedValue(null);
});

describe("resolveMinutesExportTarget", () => {
  it("keeps the old default with no choice: meeting folder when there is one", async () => {
    const r = await resolveMinutesExportTarget({ ...base, request: null, driveFolderId: "mf" });
    expect(r).toEqual({
      target: { auth: { kind: "credential", cred: { kind: "tenant", tenantId: "t1" } }, location: "district", parentFolderId: "mf" },
    });
  });

  it("…and My Drive root when there is none", async () => {
    mocks.driveWritesEnabled.mockResolvedValue(false);
    const r = await resolveMinutesExportTarget({ ...base, request: null, driveFolderId: "mf" });
    expect(r).toEqual({
      target: { auth: { kind: "userToken", accessToken: "tok" }, location: "personal", parentFolderId: undefined },
    });
  });

  it("writes into a picked folder with the person's own token, after checking it", async () => {
    const r = await resolveMinutesExportTarget({
      ...base,
      request: { target: "my-drive", folderId: FOLDER },
      driveFolderId: "mf",
    });
    expect(mocks.checkUserFolderForUpload).toHaveBeenCalledWith("tok", FOLDER);
    expect(r).toEqual({
      target: { auth: { kind: "userToken", accessToken: "tok" }, location: "personal", parentFolderId: FOLDER },
    });
  });

  it("refuses a folder Drive will not let them use", async () => {
    mocks.checkUserFolderForUpload.mockResolvedValue({ ok: false, reason: "missing" });
    const r = await resolveMinutesExportTarget({
      ...base,
      request: { target: "my-drive", folderId: FOLDER },
      driveFolderId: null,
    });
    expect("response" in r && r.response.status).toBe(409);
    expect("response" in r && (await r.response.json()).code).toBe("folder-unavailable");
  });

  it("refuses the meeting folder when the district does not write to Drive", async () => {
    mocks.driveWritesEnabled.mockResolvedValue(false);
    const r = await resolveMinutesExportTarget({ ...base, request: { target: "meeting-folder" }, driveFolderId: "mf" });
    expect("response" in r && (await r.response.json()).code).toBe("meeting-folder-unavailable");
  });

  it("asks for the Google connect step when they have no token", async () => {
    mocks.getUserDriveAccessToken.mockResolvedValue(null);
    const r = await resolveMinutesExportTarget({ ...base, request: { target: "my-drive" }, driveFolderId: null });
    expect("response" in r && (await r.response.json()).code).toBe("no-google-account");
  });
});

describe("loadMinutesGoogleDocTargets", () => {
  it("offers only My Drive without a meeting folder, whatever the district prefers", async () => {
    mocks.getTenantSetting.mockResolvedValue("meeting-folder");
    expect(await loadMinutesGoogleDocTargets("t1", null)).toEqual({ meetingFolder: false, preferred: "my-drive" });
  });

  it("preselects the district default when both are available", async () => {
    mocks.getTenantSetting.mockResolvedValue("my-drive");
    expect(await loadMinutesGoogleDocTargets("t1", "mf")).toEqual({ meetingFolder: true, preferred: "my-drive" });
  });
});

describe("shareMinutesExport", () => {
  function dbWith(emails: string[]) {
    const chain = { from: () => chain, where: async () => emails.map((email) => ({ email })) };
    return { select: () => chain } as unknown as Parameters<typeof shareMinutesExport>[0]["db"];
  }

  it("gives colleagues edit access and the district account read access", async () => {
    const r = await shareMinutesExport({
      db: dbWith(["a@d.org", "b@d.org"]),
      accessToken: "tok",
      fileId: "f",
      exporterId: "u1",
      tenantId: "t1",
      tag: "[t]",
    });
    expect(mocks.grantFileAccessAsUser).toHaveBeenCalledWith("tok", "f", "a@d.org", "writer");
    expect(mocks.grantFileAccessAsUser).toHaveBeenCalledWith("tok", "f", "t1@share.example", "reader", "group");
    expect(r).toEqual({ sharedWith: ["a@d.org", "b@d.org"], failed: [], districtAccess: true });
  });

  it("reports failures instead of throwing", async () => {
    mocks.grantFileAccessAsUser.mockImplementation(async (_t: string, _f: string, email: string) => {
      if (email !== "a@d.org") throw new Error("sharing outside domain refused");
    });
    const r = await shareMinutesExport({
      db: dbWith(["a@d.org", "b@d.org"]),
      accessToken: "tok",
      fileId: "f",
      exporterId: "u1",
      tenantId: "t1",
      tag: "[t]",
    });
    expect(r).toEqual({ sharedWith: ["a@d.org"], failed: ["b@d.org"], districtAccess: false });
  });

  it("does not try the district account when there is none", async () => {
    mocks.driveCredentialAvailable.mockResolvedValue(false);
    const r = await shareMinutesExport({
      db: dbWith([]),
      accessToken: "tok",
      fileId: "f",
      exporterId: "u1",
      tenantId: "t1",
      tag: "[t]",
    });
    expect(r.districtAccess).toBeNull();
    expect(mocks.grantFileAccessAsUser).not.toHaveBeenCalled();
  });
});
