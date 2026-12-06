import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/lib/api-auth";
import type { Role } from "@/lib/types";

/**
 * Who may open an attachment — the one rule behind the file route
 * (`/api/attachments/[id]/file`) and "Ask this document". A wrong answer here
 * is a person reading a file they were never shown, so this file is meant to
 * read as the policy itself: one scenario per line, opened or refused.
 *
 * It runs the real chain — attachmentAccessDenied → meetingAccessDenied →
 * permissions.ts — with only the settings and tenant lookups stubbed, the
 * same way public-archive-gate.test.ts does. Everything is made-up data.
 */

let plan = "CORE_PORTAL_PRO";
let archiveMode: string | null = "full";
let reviewAudience: string | null = null;

vi.mock("@/lib/tenant", () => ({
  getTenantContext: async () => ({ id: "t1", plan, slug: "d" }),
  getTenantId: async () => "t1",
}));

vi.mock("@/lib/settings", () => ({
  getTenantSetting: async (key: string) => (key === "reviewPreviewAudience" ? reviewAudience : null),
  getTenantSettings: async () => ({
    publicArchiveMode: archiveMode,
    hideFromPublic: null,
    publicViewDelayHours: "0",
  }),
}));

vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: async () => ({}) }));
vi.mock("@/lib/plan-limits", () => ({ getFreeReleasedMeetingId: async () => null }));

const { attachmentAccessDenied, isPrivateAttachment } = await import("./attachment-access");

type Status = "DRAFT" | "REVIEW" | "PUBLISHED" | "ARCHIVED";

function user(role: Role, id = `${role.toLowerCase()}-1`): AuthenticatedUser {
  return { id, name: role, email: `${id}@example.test`, role, tenantId: "t1" };
}

const ANON = null;
const READER = user("READER");
const STAFF = user("STAFF");
const OTHER_STAFF = user("STAFF", "staff-2");
const ADMIN = user("ADMIN");
const SUPERUSER = user("SUPERUSER");
const PLATFORM_ADMIN = user("PLATFORM_ADMIN");
const BOARD_MEMBER = user("BOARD_MEMBER");
const BOARD_PRESIDENT = user("BOARD_PRESIDENT");

/** A file on an item STAFF wrote, in a past meeting (no embargo applies). */
function file(
  status: Status,
  privacy: { file?: boolean; item?: boolean; section?: boolean } = {}
) {
  return {
    isPrivate: privacy.file ?? false,
    itemIsPrivate: privacy.item ?? false,
    sectionIsPrivate: privacy.section ?? false,
    itemCreatedBy: STAFF.id,
    meeting: { id: "m1", status, date: "2020-01-15", time: "7:00 PM" },
  } as Parameters<typeof attachmentAccessDenied>[0];
}

async function opens(facts: Parameters<typeof attachmentAccessDenied>[0], viewer: AuthenticatedUser | null) {
  return !(await attachmentAccessDenied(facts, viewer));
}

beforeEach(() => {
  plan = "CORE_PORTAL_PRO";
  archiveMode = "full";
  reviewAudience = null;
});

describe("isPrivateAttachment", () => {
  it("is private when the file, its item or its section is", () => {
    expect(isPrivateAttachment(file("PUBLISHED"))).toBe(false);
    expect(isPrivateAttachment(file("PUBLISHED", { file: true }))).toBe(true);
    expect(isPrivateAttachment(file("PUBLISHED", { item: true }))).toBe(true);
    expect(isPrivateAttachment(file("PUBLISHED", { section: true }))).toBe(true);
  });
});

describe("a public file on a published meeting", () => {
  it("opens for an anonymous visitor only under the full public portal", async () => {
    archiveMode = "full";
    expect(await opens(file("PUBLISHED"), ANON)).toBe(true);
    // "pdf" shows meeting tiles and the agenda PDF — not attachments.
    archiveMode = "pdf";
    expect(await opens(file("PUBLISHED"), ANON)).toBe(false);
    archiveMode = "hidden";
    expect(await opens(file("PUBLISHED"), ANON)).toBe(false);
  });

  it("does not give an anonymous visitor the portal on a plan without it", async () => {
    plan = "CORE";
    archiveMode = "full";
    expect(await opens(file("PUBLISHED"), ANON)).toBe(false);
  });

  it("opens for every signed-in member, whatever the archive mode", async () => {
    archiveMode = "hidden";
    for (const viewer of [READER, STAFF, OTHER_STAFF, ADMIN, SUPERUSER, PLATFORM_ADMIN, BOARD_MEMBER, BOARD_PRESIDENT]) {
      expect(await opens(file("PUBLISHED"), viewer), viewer.id).toBe(true);
    }
  });
});

describe("a closed-session (private) file on a published meeting", () => {
  const privacies = [{ file: true }, { item: true }, { section: true }];

  it("opens for the board and the administrators", async () => {
    for (const p of privacies) {
      for (const viewer of [BOARD_MEMBER, BOARD_PRESIDENT, ADMIN, SUPERUSER, PLATFORM_ADMIN]) {
        expect(await opens(file("PUBLISHED", p), viewer), `${viewer.id} ${JSON.stringify(p)}`).toBe(true);
      }
    }
  });

  it("is refused to anonymous visitors, readers and staff — even the staff member who wrote the item", async () => {
    for (const p of privacies) {
      for (const viewer of [ANON, READER, STAFF, OTHER_STAFF]) {
        expect(await opens(file("PUBLISHED", p), viewer), `${viewer?.id ?? "anon"} ${JSON.stringify(p)}`).toBe(false);
      }
    }
  });
});

describe("a draft meeting", () => {
  it("is refused to anonymous visitors, readers and the board", async () => {
    for (const viewer of [ANON, READER, BOARD_MEMBER, BOARD_PRESIDENT]) {
      expect(await opens(file("DRAFT"), viewer), viewer?.id ?? "anon").toBe(false);
    }
  });

  it("opens for administrators", async () => {
    for (const viewer of [ADMIN, SUPERUSER, PLATFORM_ADMIN]) {
      expect(await opens(file("DRAFT"), viewer), viewer.id).toBe(true);
      expect(await opens(file("DRAFT", { section: true }), viewer), viewer.id).toBe(true);
    }
  });

  it("opens for staff only on items they wrote", async () => {
    expect(await opens(file("DRAFT"), STAFF)).toBe(true);
    expect(await opens(file("DRAFT"), OTHER_STAFF)).toBe(false);
  });

  it("lets staff open a private file on their own public item, but nothing in a private item or section", async () => {
    expect(await opens(file("DRAFT", { file: true }), STAFF)).toBe(true);
    expect(await opens(file("DRAFT", { item: true }), STAFF)).toBe(false);
    expect(await opens(file("DRAFT", { section: true }), STAFF)).toBe(false);
    expect(await opens(file("DRAFT", { file: true }), OTHER_STAFF)).toBe(false);
  });
});

describe("a meeting in review", () => {
  it("is shown to the board president by default, not other board members", async () => {
    reviewAudience = null; // never set: the default audience is the president
    expect(await opens(file("REVIEW"), BOARD_PRESIDENT)).toBe(true);
    expect(await opens(file("REVIEW"), BOARD_MEMBER)).toBe(false);
  });

  it("is shown to every board member when the district shares the preview with the board", async () => {
    reviewAudience = "BOARD";
    expect(await opens(file("REVIEW"), BOARD_MEMBER)).toBe(true);
    // Closed session in review still stays with the board and administrators.
    expect(await opens(file("REVIEW", { section: true }), BOARD_MEMBER)).toBe(true);
    expect(await opens(file("REVIEW", { section: true }), OTHER_STAFF)).toBe(false);
  });

  it("is refused to anonymous visitors and readers", async () => {
    for (const viewer of [ANON, READER]) {
      expect(await opens(file("REVIEW"), viewer), viewer?.id ?? "anon").toBe(false);
    }
  });

  it("opens for administrators, and for staff on their own items", async () => {
    for (const viewer of [ADMIN, SUPERUSER, PLATFORM_ADMIN, STAFF]) {
      expect(await opens(file("REVIEW"), viewer), viewer.id).toBe(true);
    }
    expect(await opens(file("REVIEW"), OTHER_STAFF)).toBe(false);
  });
});

describe("an archived meeting", () => {
  it("is treated like a draft, never as public", async () => {
    for (const viewer of [ANON, READER, BOARD_MEMBER]) {
      expect(await opens(file("ARCHIVED"), viewer), viewer?.id ?? "anon").toBe(false);
    }
    expect(await opens(file("ARCHIVED"), ADMIN)).toBe(true);
  });
});
