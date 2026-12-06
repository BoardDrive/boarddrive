import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/lib/api-auth";
import type { Role } from "@/lib/types";

type Mode = "ask" | "always" | "never";

const m = vi.hoisted(() => ({
  isAiEnabled: vi.fn(async (_tenantId?: string | null) => true),
  getAttachmentConsentMode: vi.fn(async (_tenantId?: string | null) => "ask" as Mode),
  recordDisclosure: vi.fn(async (_entry: Record<string, unknown>) => undefined),
}));

vi.mock("@/lib/ai-settings", () => ({
  isAiEnabled: m.isAiEnabled,
  getAttachmentConsentMode: m.getAttachmentConsentMode,
}));
vi.mock("@/lib/disclosure-log", () => ({ recordDisclosure: m.recordDisclosure }));

const { resolveAiConsent } = await import("./resolve-consent");

function user(role: Role, overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return { id: `u-${role}`, name: "Pat Example", email: "pat@example.test", role, tenantId: "t1", ...overrides };
}

type Ctx = Parameters<typeof resolveAiConsent>[1];

function ctx(overrides: Partial<Ctx> = {}): Ctx {
  return {
    section: { isPrivate: false },
    item: { id: "item-1", isPrivate: false },
    meetingId: "meeting-1",
    requestedConsent: true,
    requestedPrivate: false,
    ...overrides,
  };
}

const privateSection = { section: { isPrivate: true } };
const privateItem = { item: { id: "item-1", isPrivate: true } };

beforeEach(() => {
  vi.clearAllMocks();
  m.isAiEnabled.mockResolvedValue(true);
  m.getAttachmentConsentMode.mockResolvedValue("ask");
});

describe("resolveAiConsent — effective privacy", () => {
  it("keeps a public upload in a public item public", async () => {
    expect(await resolveAiConsent(user("STAFF"), ctx())).toMatchObject({ isPrivate: false });
  });

  it("lets the uploader mark a file private anywhere", async () => {
    expect(await resolveAiConsent(user("STAFF"), ctx({ requestedPrivate: true }))).toMatchObject({ isPrivate: true });
  });

  it("floors privacy at the parent: a file in a private section or item cannot be made public", async () => {
    m.getAttachmentConsentMode.mockResolvedValue("never");
    expect(await resolveAiConsent(user("SUPERUSER"), ctx(privateSection))).toMatchObject({ isPrivate: true });
    expect(await resolveAiConsent(user("SUPERUSER"), ctx(privateItem))).toMatchObject({ isPrivate: true });
  });
});

describe("resolveAiConsent — district switches", () => {
  it("sends nothing while the master AI switch is off, whatever the request or mode says", async () => {
    m.isAiEnabled.mockResolvedValue(false);
    m.getAttachmentConsentMode.mockResolvedValue("always");
    expect(await resolveAiConsent(user("SUPERUSER"), ctx())).toEqual({ aiConsent: false, isPrivate: false });
    expect(m.getAttachmentConsentMode).not.toHaveBeenCalled();
    expect(m.recordDisclosure).not.toHaveBeenCalled();
  });

  it("'never' refuses consent even for an explicit regeneration by a superuser on closed session", async () => {
    m.getAttachmentConsentMode.mockResolvedValue("never");
    const result = await resolveAiConsent(user("SUPERUSER"), ctx({ ...privateSection, explicitRequest: true }));
    expect(result).toEqual({ aiConsent: false, isPrivate: true });
    expect(m.recordDisclosure).not.toHaveBeenCalled();
  });

  it("'always' consents to routine public content even when the client posted aiConsent: false", async () => {
    m.getAttachmentConsentMode.mockResolvedValue("always");
    const result = await resolveAiConsent(user("STAFF"), ctx({ requestedConsent: false, declinedDescription: "x" }));
    expect(result).toEqual({ aiConsent: true, isPrivate: false });
  });

  it("'always' still consents when only the file itself is marked private", async () => {
    m.getAttachmentConsentMode.mockResolvedValue("always");
    const result = await resolveAiConsent(user("STAFF"), ctx({ requestedConsent: false, requestedPrivate: true }));
    expect(result).toEqual({ aiConsent: true, isPrivate: true });
  });

  it("'always' does not answer for closed-session content: posting aiConsent: true still needs an override", async () => {
    m.getAttachmentConsentMode.mockResolvedValue("always");
    const result = await resolveAiConsent(user("STAFF"), ctx(privateSection));
    expect("response" in result && result.response.status).toBe(403);
  });

  it("'always' falls back to the uploader's answer on an explicit request", async () => {
    m.getAttachmentConsentMode.mockResolvedValue("always");
    const result = await resolveAiConsent(user("STAFF"), ctx({ requestedConsent: false, explicitRequest: true }));
    expect(result).toEqual({ aiConsent: false, isPrivate: false, declinedDescription: undefined });
  });
});

describe("resolveAiConsent — 'ask' on public content", () => {
  it("takes the uploader's yes", async () => {
    expect(await resolveAiConsent(user("STAFF"), ctx())).toEqual({ aiConsent: true, isPrivate: false });
    expect(m.recordDisclosure).not.toHaveBeenCalled();
  });

  it("takes the uploader's no and keeps their typed description, trimmed", async () => {
    const result = await resolveAiConsent(
      user("STAFF"),
      ctx({ requestedConsent: false, declinedDescription: "  Budget amendment memo  " })
    );
    expect(result).toEqual({ aiConsent: false, isPrivate: false, declinedDescription: "Budget amendment memo" });
  });

  it("drops a blank or missing description so naming falls back to the redacted file name", async () => {
    for (const declinedDescription of [undefined, "", "   "]) {
      const result = await resolveAiConsent(user("STAFF"), ctx({ requestedConsent: false, declinedDescription }));
      expect(result).toEqual({ aiConsent: false, isPrivate: false, declinedDescription: undefined });
    }
  });
});

describe("resolveAiConsent — closed-session override", () => {
  it.each<Role>(["STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC"])(
    "refuses %s with a 403 and records nothing",
    async (role) => {
      const result = await resolveAiConsent(user(role), ctx(privateItem));
      expect("response" in result).toBe(true);
      if (!("response" in result)) return;
      expect(result.response.status).toBe(403);
      expect(await result.response.json()).toEqual({
        error: "AI processing of closed-session attachments requires an administrator override.",
      });
      expect(m.recordDisclosure).not.toHaveBeenCalled();
    }
  );

  it.each<Role>(["SUPERUSER", "ADMIN", "PLATFORM_ADMIN"])(
    "lets %s override, and writes the override to the disclosure log first",
    async (role) => {
      const actor = user(role);
      const result = await resolveAiConsent(actor, ctx({ ...privateSection, meetingId: "m-9", item: { id: "i-9", isPrivate: false } }));
      expect(result).toEqual({ aiConsent: true, isPrivate: true });
      expect(m.recordDisclosure).toHaveBeenCalledTimes(1);
      expect(m.recordDisclosure).toHaveBeenCalledWith({
        meetingId: "m-9",
        agendaItemId: "i-9",
        event: "consent_override",
        aiConsent: true,
        actorUserId: actor.id,
        actorLabel: actor.email,
        overrideByUserId: actor.id,
        wasPrivate: true,
        detail: "AI processing authorized on closed-session content",
      });
    }
  );

  it("labels the actor by name, then id, when there is no email", async () => {
    await resolveAiConsent(user("ADMIN", { email: undefined as unknown as string }), ctx(privateItem));
    expect(m.recordDisclosure.mock.calls[0][0]).toMatchObject({ actorLabel: "Pat Example" });

    m.recordDisclosure.mockClear();
    await resolveAiConsent(
      user("ADMIN", { email: undefined as unknown as string, name: undefined as unknown as string }),
      ctx(privateItem)
    );
    expect(m.recordDisclosure.mock.calls[0][0]).toMatchObject({ actorLabel: "u-ADMIN" });
  });

  it("does not grant consent when the override cannot be recorded", async () => {
    m.recordDisclosure.mockRejectedValueOnce(new Error("disclosure log unavailable"));
    await expect(resolveAiConsent(user("SUPERUSER"), ctx(privateSection))).rejects.toThrow(
      "disclosure log unavailable"
    );
  });

  it("needs no override when the uploader declines on closed-session content", async () => {
    const result = await resolveAiConsent(user("STAFF"), ctx({ ...privateItem, requestedConsent: false }));
    expect(result).toEqual({ aiConsent: false, isPrivate: true, declinedDescription: undefined });
    expect(m.recordDisclosure).not.toHaveBeenCalled();
  });
});
