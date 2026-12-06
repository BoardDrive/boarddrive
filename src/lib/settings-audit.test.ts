import { describe, expect, it } from "vitest";
import {
  AUDIT_VALUE_MAX_CHARS,
  buildAuditRows,
  diffSettings,
  systemActor,
  type SettingsActor,
} from "./settings-audit";

const person: SettingsActor = { userId: "u-1", label: "pat@district.org", actingAsLabel: null };

describe("diffSettings", () => {
  it("drops keys whose submitted value equals the stored one", () => {
    // The Settings page submits every field it manages, changed or not.
    const stored = new Map([
      ["aiEnabled", "true"],
      ["districtName", "Springfield"],
    ]);
    const changes = diffSettings(stored, [
      ["aiEnabled", "true"],
      ["districtName", "Springfield"],
    ]);
    expect(changes).toEqual([]);
  });

  it("reports the old value for a real change", () => {
    const stored = new Map([["attachmentAiConsentMode", "always"]]);
    expect(diffSettings(stored, [["attachmentAiConsentMode", "never"]])).toEqual([
      { key: "attachmentAiConsentMode", oldValue: "always", newValue: "never" },
    ]);
  });

  it("treats a key with no row as a first write, even when the value is the default", () => {
    // The panel materializes defaults for keys it has never saved. That is a
    // change to the stored state, and the row must say there was no prior row.
    const changes = diffSettings(new Map(), [["aiFileDescriptionEnabled", "true"]]);
    expect(changes).toEqual([
      { key: "aiFileDescriptionEnabled", oldValue: null, newValue: "true" },
    ]);
  });

  it("does not confuse a stored empty string with no row", () => {
    const stored = new Map([["commandBarEmails", ""]]);
    expect(diffSettings(stored, [["commandBarEmails", ""]])).toEqual([]);
    expect(diffSettings(stored, [["commandBarEmails", "a@b.org"]])).toEqual([
      { key: "commandBarEmails", oldValue: "", newValue: "a@b.org" },
    ]);
  });

  it("lets the last submitted value for a key win", () => {
    const stored = new Map([["aiEnabled", "true"]]);
    const changes = diffSettings(stored, [
      ["aiEnabled", "false"],
      ["aiEnabled", "true"],
    ]);
    expect(changes).toEqual([]);
  });

  it("reproduces the 10-15 save: one click on Never moves three keys", () => {
    const stored = new Map([
      ["attachmentAiConsentMode", "always"],
      ["aiAttachmentSummaryEnabled", "true"],
      ["aiEnabled", "true"],
    ]);
    const changes = diffSettings(stored, [
      ["attachmentAiConsentMode", "never"],
      ["aiFileDescriptionEnabled", "false"],
      ["aiAttachmentSummaryEnabled", "false"],
      ["aiEnabled", "true"],
    ]);
    expect(changes.map((c) => c.key).sort()).toEqual([
      "aiAttachmentSummaryEnabled",
      "aiFileDescriptionEnabled",
      "attachmentAiConsentMode",
    ]);
  });
});

describe("buildAuditRows", () => {
  it("copies values and the actor onto each row", () => {
    const rows = buildAuditRows(
      [{ key: "aiEnabled", oldValue: "true", newValue: "false" }],
      person,
      "settings_page",
    );
    expect(rows).toEqual([
      {
        key: "aiEnabled",
        oldValue: "true",
        newValue: "false",
        redacted: false,
        actorUserId: "u-1",
        actorLabel: "pat@district.org",
        actingAsLabel: null,
        source: "settings_page",
      },
    ]);
  });

  it("records an impersonator as the actor and the target as acting-as", () => {
    const [row] = buildAuditRows(
      [{ key: "aiEnabled", oldValue: "true", newValue: "false" }],
      { userId: "admin-1", label: "admin@boarddrive.com", actingAsLabel: "pat@district.org" },
      "settings_page",
    );
    expect(row.actorLabel).toBe("admin@boarddrive.com");
    expect(row.actingAsLabel).toBe("pat@district.org");
  });

  it("labels a non-person writer without a user id", () => {
    const [row] = buildAuditRows(
      [{ key: "aiAttachmentSummaryEnabled", oldValue: "false", newValue: "true" }],
      systemActor("Plan upgrade to Pro"),
      "billing_upgrade",
    );
    expect(row.actorUserId).toBeNull();
    expect(row.actorLabel).toBe("Plan upgrade to Pro");
    expect(row.source).toBe("billing_upgrade");
  });

  it("withholds image values but keeps that the key changed", () => {
    const [row] = buildAuditRows(
      [{ key: "brandLogo", oldValue: "data:image/png;base64,AAAA", newValue: "data:image/png;base64,BBBB" }],
      person,
      "settings_page",
    );
    expect(row).toMatchObject({ key: "brandLogo", oldValue: null, newValue: null, redacted: true });
  });

  it("withholds rather than truncates an oversized value", () => {
    const big = "x".repeat(AUDIT_VALUE_MAX_CHARS + 1);
    const [row] = buildAuditRows(
      [{ key: "minutesSpeakers", oldValue: "[]", newValue: big }],
      person,
      "settings_page",
    );
    expect(row.redacted).toBe(true);
    expect(row.newValue).toBeNull();
    expect(row.oldValue).toBeNull();
  });

  it("keeps a value exactly at the cap", () => {
    const edge = "x".repeat(AUDIT_VALUE_MAX_CHARS);
    const [row] = buildAuditRows(
      [{ key: "videoRecordingLink", oldValue: null, newValue: edge }],
      person,
      "settings_page",
    );
    expect(row.redacted).toBe(false);
    expect(row.newValue).toBe(edge);
  });
});
