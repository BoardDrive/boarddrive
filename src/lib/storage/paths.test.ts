import { describe, it, expect } from "vitest";
import {
  incomingAttachmentPath,
  incomingMinutesAudioPath,
  incomingPolicyPath,
  parseIncomingAttachmentKey,
  parseIncomingMinutesAudioKey,
  parseIncomingMinutesKey,
  parseIncomingPolicyKey,
  tenantPrefix,
  assertKeyForTenant,
} from "./paths";

describe("storage paths", () => {
  const tenantId = "tenant-abc";

  it("encodes meeting/section/item in the incoming attachment pathname", () => {
    const key = incomingAttachmentPath({
      tenantId,
      meetingId: "meet-1",
      sectionId: "sec-2",
      itemId: "item-3",
      uploadId: "up-4",
      fileName: "Board Packet.pdf",
    });
    expect(key.startsWith(tenantPrefix(tenantId))).toBe(true);
    expect(parseIncomingAttachmentKey(key, tenantId)).toEqual({
      meetingId: "meet-1",
      sectionId: "sec-2",
      itemId: "item-3",
    });
  });

  it("rejects a key from another tenant", () => {
    const key = incomingAttachmentPath({
      tenantId: "other",
      meetingId: "meet-1",
      sectionId: "sec-2",
      itemId: "item-3",
      uploadId: "up-4",
      fileName: "a.pdf",
    });
    expect(() => parseIncomingAttachmentKey(key, tenantId)).toThrow(
      /outside this tenant/
    );
    expect(() => assertKeyForTenant(key, tenantId)).toThrow(/outside this tenant/);
  });

  it("parses incoming minutes keys", () => {
    const parsed = parseIncomingMinutesKey(
      `tenants/${tenantId}/incoming/minutes/meet-9/up-1/minutes.pdf`,
      tenantId
    );
    expect(parsed).toEqual({ meetingId: "meet-9" });
  });

  it("round-trips a Minute Maker recording key to its meeting", () => {
    const key = incomingMinutesAudioPath({
      tenantId,
      meetingId: "meet-9",
      uploadId: "up-1",
      fileName: "board meeting.m4a",
    });
    expect(key).toBe(`tenants/${tenantId}/incoming/minutes-audio/meet-9/up-1/board_meeting.m4a`);
    expect(parseIncomingMinutesAudioKey(key, tenantId)).toEqual({ meetingId: "meet-9" });
  });

  it("refuses a recording key from another prefix, kind or tenant", () => {
    // A minutes-file key names a meeting too, but is not a recording.
    expect(
      parseIncomingMinutesAudioKey(`tenants/${tenantId}/incoming/minutes/meet-9/up-1/a.m4a`, tenantId)
    ).toBeNull();
    expect(
      parseIncomingMinutesAudioKey(`tenants/${tenantId}/incoming/minutes-audio/meet-9/a.m4a`, tenantId)
    ).toBeNull();
    expect(() =>
      parseIncomingMinutesAudioKey("tenants/other/incoming/minutes-audio/meet-9/up-1/a.m4a", tenantId)
    ).toThrow();
    expect(() =>
      parseIncomingMinutesAudioKey(
        `tenants/${tenantId}/incoming/minutes-audio/../../other/up-1/a.m4a`,
        tenantId
      )
    ).toThrow();
  });

  it("throws on a null or empty tenant rather than writing tenants/null/…", () => {
    const key = incomingAttachmentPath({
      tenantId: "tenant-abc",
      meetingId: "meet-1",
      sectionId: "sec-2",
      itemId: "item-3",
      uploadId: "up-4",
      fileName: "a.pdf",
    });
    expect(() => assertKeyForTenant(key, "")).toThrow(/Tenant context is required/);
    expect(() => assertKeyForTenant(key, "null")).toThrow(/Tenant context is required/);
  });

  it("treats a pathname for a different item as a mismatch at ingest", () => {
    const key = incomingAttachmentPath({
      tenantId,
      meetingId: "meet-1",
      sectionId: "sec-2",
      itemId: "item-3",
      uploadId: "up-4",
      fileName: "a.pdf",
    });
    const parsed = parseIncomingAttachmentKey(key, tenantId);
    expect(parsed?.itemId === "item-other").toBe(false);
    expect(parsed).toEqual({
      meetingId: "meet-1",
      sectionId: "sec-2",
      itemId: "item-3",
    });
  });

  it("builds a copy destination under the target meeting, not the source", () => {
    const dest = incomingAttachmentPath({
      tenantId,
      meetingId: "dest-meeting",
      sectionId: "dest-section",
      itemId: "dest-item",
      uploadId: "copy-1",
      fileName: "memo.pdf",
    });
    expect(parseIncomingAttachmentKey(dest, tenantId)).toEqual({
      meetingId: "dest-meeting",
      sectionId: "dest-section",
      itemId: "dest-item",
    });
    expect(dest.includes("source-meeting")).toBe(false);
  });
});

describe("policy manual paths", () => {
  const tenantId = "tenant-abc";

  it("round-trips an upload id and sits under the tenant's incoming prefix", () => {
    const key = incomingPolicyPath({
      tenantId,
      uploadId: "up-1",
      fileName: "Board Policy Manual.pdf",
    });
    expect(key).toBe(`tenants/${tenantId}/incoming/policies/up-1/Board_Policy_Manual.pdf`);
    expect(key.startsWith(tenantPrefix(tenantId))).toBe(true);
    expect(parseIncomingPolicyKey(key, tenantId)).toEqual({ uploadId: "up-1" });
  });

  it("refuses a key belonging to another tenant", () => {
    const key = incomingPolicyPath({
      tenantId: "other-tenant",
      uploadId: "up-1",
      fileName: "manual.pdf",
    });
    expect(() => parseIncomingPolicyKey(key, tenantId)).toThrow();
  });

  it("refuses traversal out of the tenant prefix", () => {
    expect(() =>
      parseIncomingPolicyKey(`tenants/${tenantId}/../other/incoming/policies/a/b.pdf`, tenantId)
    ).toThrow();
  });

  it("rejects a prefix that only looks like this tenant's", () => {
    expect(() =>
      assertKeyForTenant(`tenants/${tenantId}-evil/incoming/policies/up-1/x.pdf`, tenantId)
    ).toThrow();
  });

  it("does not accept an attachment key as a policy key", () => {
    const key = incomingAttachmentPath({
      tenantId,
      meetingId: "m",
      sectionId: "s",
      itemId: "i",
      uploadId: "u",
      fileName: "a.pdf",
    });
    expect(parseIncomingPolicyKey(key, tenantId)).toBeNull();
  });

  it("rejects extra nesting under the policies prefix", () => {
    expect(
      parseIncomingPolicyKey(
        `tenants/${tenantId}/incoming/policies/up-1/nested/x.pdf`,
        tenantId
      )
    ).toBeNull();
  });
});
