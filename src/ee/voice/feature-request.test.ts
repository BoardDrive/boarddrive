import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  claimRows: [{ id: "c1" }] as { id: string }[],
  sets: [] as Record<string, unknown>[],
  user: { name: "Pat Lee", email: "pat@district.org", role: "SUPERUSER" } as Record<string, unknown> | undefined,
  call: undefined as Record<string, unknown> | undefined,
  platform: {} as Record<string, string>,
  briefingsOn: true,
  send: vi.fn(),
}));

vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({
    update: () => ({
      set: (values: Record<string, unknown>) => {
        m.sets.push(values);
        const where = () => ({ returning: async () => m.claimRows });
        return { where };
      },
    }),
    query: {
      users: { findFirst: async () => m.user },
      phoneCalls: { findFirst: async () => m.call },
    },
  }),
}));
vi.mock("@/lib/tenant", () => ({
  getTenantById: async (id: string) => ({ id, name: "Lincoln USD", slug: "lincoln", plan: "FREE", status: "ACTIVE" }),
}));
vi.mock("@/lib/settings", () => ({
  getTenantSetting: async () => "Lincoln Unified",
  getPlatformSetting: async (key: string) => m.platform[key] ?? null,
}));
vi.mock("@/lib/features-server", () => ({ featureEnabled: async () => m.briefingsOn }));
vi.mock("@/lib/feature-requests/notify", async (orig) => ({
  ...(await orig<typeof import("@/lib/feature-requests/notify")>()),
  sendFeatureRequestEmails: m.send,
}));

import {
  FEATURE_REQUEST_TOOLS,
  buildFeatureRequestInstructions,
  parseFeatureRequestArgs,
  runFeatureRequestTool,
} from "./feature-request";
import { resolveCallToken } from "./server";
import { signCallToken } from "./call-token";

const valid = {
  title: "Bulk minutes import",
  problem: "Typing old minutes by hand",
  desiredOutcome: "Upload a folder and have them filed",
  urgency: "high",
  quotes: ["a whole day", "", 7],
  callerConfirmed: true,
};
const ctx = { tenantId: "t1", callId: "c1", userId: "u1" };

beforeEach(() => {
  m.claimRows = [{ id: "c1" }];
  m.sets = [];
  m.user = { name: "Pat Lee", email: "pat@district.org", role: "SUPERUSER" };
  m.send.mockReset();
});

describe("instructions and tools", () => {
  it("name the caller and district and carry no agenda", () => {
    const text = buildFeatureRequestInstructions({ districtName: "Lincoln USD", callerFirstName: "Pat" });
    expect(text).toContain("Pat from Lincoln USD");
    expect(text).toContain("save_feature_request");
    expect(text).not.toMatch(/agenda outline|get_agenda_item/i);
    expect(text).toMatch(/Never promise/);
  });

  it("offer only save and end_call", () => {
    expect(FEATURE_REQUEST_TOOLS.map((t) => t.name)).toEqual(["save_feature_request", "end_call"]);
  });
});

describe("parseFeatureRequestArgs", () => {
  it("refuses an unconfirmed request", () => {
    const parsed = parseFeatureRequestArgs(JSON.stringify({ ...valid, callerConfirmed: false }));
    expect(parsed.ok).toBe(false);
  });

  it("requires title, problem and desiredOutcome", () => {
    expect(parseFeatureRequestArgs(JSON.stringify({ ...valid, problem: "  " })).ok).toBe(false);
  });

  it("refuses bad JSON", () => {
    expect(parseFeatureRequestArgs("{not json").ok).toBe(false);
  });

  it("normalises, caps and drops junk", () => {
    const parsed = parseFeatureRequestArgs(
      JSON.stringify({ ...valid, title: `  ${"x".repeat(500)}\n`, urgency: "urgent!!" })
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.request.title).toHaveLength(120);
    expect(parsed.request.urgency).toBeNull();
    expect(parsed.request.quotes).toEqual(["a whole day"]);
    expect(parsed.request.workaround).toBe("");
  });
});

describe("runFeatureRequestTool", () => {
  it("sends once and reports the copy", async () => {
    m.send.mockResolvedValue({ operatorSent: true, submitterSent: true });
    const out = JSON.parse(await runFeatureRequestTool(ctx, "save_feature_request", JSON.stringify(valid)));
    expect(out.ok).toBe(true);
    expect(out.note).toMatch(/copy is on its way/);
    expect(m.send).toHaveBeenCalledTimes(1);
    expect(m.send.mock.calls[0][1]).toMatchObject({
      email: "pat@district.org",
      districtName: "Lincoln Unified",
      districtSlug: "lincoln",
    });
  });

  it("does not send a second time", async () => {
    m.claimRows = [];
    const out = JSON.parse(await runFeatureRequestTool(ctx, "save_feature_request", JSON.stringify(valid)));
    expect(out.note).toMatch(/Already sent/);
    expect(m.send).not.toHaveBeenCalled();
  });

  it("does not promise a copy that failed", async () => {
    m.send.mockResolvedValue({ operatorSent: true, submitterSent: false });
    const out = JSON.parse(await runFeatureRequestTool(ctx, "save_feature_request", JSON.stringify(valid)));
    expect(out.note).toMatch(/do not promise/);
  });

  it("releases the claim when the operator email fails", async () => {
    m.send.mockResolvedValue({ operatorSent: false, submitterSent: false });
    const out = JSON.parse(await runFeatureRequestTool(ctx, "save_feature_request", JSON.stringify(valid)));
    expect(out.ok).toBe(false);
    expect(m.sets.at(-1)).toEqual({ resultSentAt: null });
  });

  it("claims nothing for an unconfirmed request", async () => {
    await runFeatureRequestTool(ctx, "save_feature_request", JSON.stringify({ ...valid, callerConfirmed: false }));
    expect(m.sets).toEqual([]);
  });

  it("answers end_call and refuses unknown tools", async () => {
    expect(JSON.parse(await runFeatureRequestTool(ctx, "end_call", "{}"))).toEqual({ ok: true });
    expect(JSON.parse(await runFeatureRequestTool(ctx, "get_agenda_item", "{}")).error).toMatch(/Unknown tool/);
  });
});

describe("resolveCallToken gates each kind on its own switch", () => {
  beforeEach(() => {
    process.env.AUTH_SECRET = "test-secret";
    m.platform = {};
    m.briefingsOn = true;
  });
  const token = () => signCallToken({ callId: "c1", tenantId: "t1" });

  it("a feature-request call needs the platform switch, not briefings", async () => {
    m.call = { id: "c1", kind: "feature_request", meetingId: null, userId: "u1" };
    m.briefingsOn = false;
    expect(await resolveCallToken(token())).toBeNull();
    m.platform.featureRequestCallsEnabled = "true";
    expect((await resolveCallToken(token()))?.kind).toBe("feature_request");
  });

  it("a feature-request call ends for a caller no longer a superuser", async () => {
    m.call = { id: "c1", kind: "feature_request", meetingId: null, userId: "u1" };
    m.platform.featureRequestCallsEnabled = "true";
    m.user = { role: "ADMIN" };
    expect(await resolveCallToken(token())).toBeNull();
  });

  it("a briefing ignores the feature-request switch", async () => {
    m.call = { id: "c1", kind: "briefing", meetingId: "mtg", userId: "u1" };
    expect((await resolveCallToken(token()))?.kind).toBe("briefing");
    m.briefingsOn = false;
    m.platform.featureRequestCallsEnabled = "true";
    expect(await resolveCallToken(token())).toBeNull();
  });
});
