import { describe, expect, it, vi } from "vitest";

// queries.ts opens no connection at import time, but keep it that way here.
vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: vi.fn() }));

import { CLIENT_STORAGE_KEY_PLACEHOLDER, mapAttachmentForViewer } from "./queries";

const row = {
  id: "a1",
  agendaItemId: "i1",
  fileName: "Student_referral_redacted.pdf",
  description: "Board-only context",
  driveFileId: null,
  storageKey: "tenants/t1/incoming/Ellery_Marcus_referral.pdf",
  storageProvider: "neon",
  mimeType: "application/pdf",
  fileSize: 10,
  sortOrder: 0,
  isPrivate: false,
  url: null,
  aiSummary: "A summary of a named student.",
  aiConsent: true,
  htmlContent: "<p>board-only paste</p>",
} as unknown as Parameters<typeof mapAttachmentForViewer>[0];

describe("mapAttachmentForViewer", () => {
  it("never returns the real storage key or the raw paste body", () => {
    const out = mapAttachmentForViewer(row, false) as Record<string, unknown>;
    expect(out.storageKey).toBe(CLIENT_STORAGE_KEY_PLACEHOLDER);
    expect(JSON.stringify(out)).not.toContain("Ellery_Marcus");
    expect(JSON.stringify(out)).not.toContain("tenants/t1");
    expect("htmlContent" in out).toBe(false);
    expect("aiConsent" in out).toBe(false);
  });

  it("withholds the description and AI summary from viewers who never see AI content", () => {
    const out = mapAttachmentForViewer(row, true);
    expect(out.description).toBeUndefined();
    expect(out.aiSummary).toBeNull();
  });

  it("gives them to viewers who may", () => {
    const out = mapAttachmentForViewer(row, false);
    expect(out.description).toBe("Board-only context");
    expect(out.aiSummary).toBe("A summary of a named student.");
  });

  it("keeps a file with no stored bytes as it is, so link rows stay recognisable", () => {
    const link = { ...row, storageKey: null, url: "https://example.org/x" } as typeof row;
    const out = mapAttachmentForViewer(link, false);
    expect(out.storageKey).toBeNull();
    expect(out.url).toBe("https://example.org/x");
  });
});
