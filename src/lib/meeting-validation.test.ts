import { describe, expect, it } from "vitest";
import {
  CREATABLE_MEETING_STATUSES,
  invalidCreatableStatus,
  invalidMeetingFields,
} from "./meeting-validation";
import { MEETING_TYPES } from "./types";

/**
 * The meeting create/update boundary.
 *
 * Both routes wrote straight to Postgres: a bad `type` reached the enum and a
 * null `title` reached NOT NULL, so the caller got a 500 where they should have
 * been told what was wrong — and on the update path that 500 landed AFTER the
 * attachment renames had already run, leaving files named for a date the
 * meeting never took.
 *
 * `status` is the other half. It is a transition with side effects (publishedAt,
 * the Drive folder rename, the agenda artifact, the summary workflow), so a
 * meeting must not be able to reach PUBLISHED by having a column set.
 */
describe("invalidMeetingFields", () => {
  it("accepts a fully specified, valid body", () => {
    expect(
      invalidMeetingFields({
        title: "Regular Board Meeting",
        type: "REGULAR",
        date: "2026-09-17",
        time: "19:00",
        location: "District Office",
      })
    ).toBeNull();
  });

  it("accepts an empty body — the update route sends only what changed", () => {
    expect(invalidMeetingFields({})).toBeNull();
  });

  it.each([
    ["a title that is only whitespace", { title: "   " }],
    ["a null title", { title: null }],
    ["a non-string title", { title: 42 }],
    ["an unknown meeting type", { type: "BANQUET" }],
    ["a US-format date", { date: "09/17/2026" }],
    ["a date that is not a string", { date: 20260917 }],
    ["a numeric time", { time: 1900 }],
    ["a non-string location", { location: { room: "A" } }],
  ])("rejects %s", (_label, input) => {
    expect(invalidMeetingFields(input)).toBeTruthy();
  });

  it("names the accepted types when the type is wrong", () => {
    const message = invalidMeetingFields({ type: "BANQUET" });
    for (const type of MEETING_TYPES) {
      expect(message).toContain(type);
    }
  });

  it("accepts every type the product ships", () => {
    for (const type of MEETING_TYPES) {
      expect(invalidMeetingFields({ type })).toBeNull();
    }
  });
});

describe("invalidCreatableStatus", () => {
  it("allows the pre-publication statuses", () => {
    for (const status of CREATABLE_MEETING_STATUSES) {
      expect(invalidCreatableStatus(status)).toBeNull();
    }
  });

  it("allows an omitted status — the route defaults it to DRAFT", () => {
    expect(invalidCreatableStatus(undefined)).toBeNull();
  });

  it.each(["PUBLISHED", "ARCHIVED"])(
    "refuses to create a meeting directly in %s",
    (status) => {
      // Born PUBLISHED meant publishedAt null, no Drive folder, no agenda PDF
      // and no summary — a record that reads as posted public notice and never
      // was. Those side effects belong to the transition routes.
      expect(invalidCreatableStatus(status)).toBeTruthy();
    }
  );

  it("refuses a status that is not a status at all", () => {
    expect(invalidCreatableStatus("banana")).toBeTruthy();
    expect(invalidCreatableStatus(7)).toBeTruthy();
  });
});
