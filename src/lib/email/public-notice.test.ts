import { describe, expect, it } from "vitest";
import {
  formatReleaseMoment,
  normalizePressEmail,
  publicNoticeAgendaUrl,
  publicNoticeEmail,
} from "./public-notice";
import { getMeetingScheduledAt, publicReleaseAt } from "@/lib/public-visibility";

const base = {
  to: "news@example.com",
  districtName: "Westfield D200",
  meetingTitle: "Regular Meeting",
  meetingDate: "2026-10-12",
  meetingTime: "7:00 PM",
  meetingLocation: "Board Room",
  meetingId: "11111111-2222-3333-4444-555555555555",
  baseUrl: "https://app.example.com",
  tenantSlug: "westfield",
  timeZone: "America/Chicago",
  now: new Date("2026-10-05T12:00:00Z"),
};

describe("normalizePressEmail", () => {
  it("lower-cases and trims", () => {
    expect(normalizePressEmail("  Newsroom@Example.COM ")).toBe("newsroom@example.com");
  });

  it("rejects what is not an address", () => {
    for (const bad of ["", "   ", "not-an-email", "a@b", "a b@c.com", "a@b.com, c@d.com", null, 5]) {
      expect(normalizePressEmail(bad)).toBeNull();
    }
  });
});

describe("publicNoticeAgendaUrl", () => {
  it("links the public meeting page under the district slug", () => {
    expect(publicNoticeAgendaUrl("https://app.example.com", "westfield", "abc")).toBe(
      "https://app.example.com/westfield/meetings/abc"
    );
    expect(publicNoticeAgendaUrl("https://app.example.com", null, "abc")).toBe(
      "https://app.example.com/meetings/abc"
    );
  });
});

describe("publicReleaseAt", () => {
  it("is the meeting start minus the delay, as the visibility gate reads it", () => {
    const meeting = { date: "2026-10-12", time: "7:00 PM" };
    // The district's zone, not Central: an Eastern district's 7 PM is an hour
    // earlier than Central's, and the gate counts back from that instant.
    for (const zone of ["America/New_York", "America/Chicago", "America/Los_Angeles"]) {
      const start = getMeetingScheduledAt(meeting.date, meeting.time, zone)!;
      expect(publicReleaseAt(meeting, 48, zone)!.getTime(), zone).toBe(start.getTime() - 48 * 3_600_000);
    }
  });

  it("is null when there is no hold or the time does not parse", () => {
    expect(publicReleaseAt({ date: "2026-10-12", time: "7:00 PM" }, 0, "America/Chicago")).toBeNull();
    expect(publicReleaseAt({ date: "2026-10-12", time: "evening" }, 48, "America/Chicago")).toBeNull();
  });
});

describe("publicNoticeEmail", () => {
  // 7:00 PM CDT on Oct 12, minus 72h = 7:00 PM CDT on Oct 9.
  const releaseAt = publicReleaseAt({ date: "2026-10-12", time: "7:00 PM" }, 72, base.timeZone);

  it("says when the agenda opens and that the link waits until then", () => {
    const email = publicNoticeEmail({ ...base, releaseAt });
    expect(email.subject).toContain("opens to the public");
    expect(email.subject).toContain("Friday, October 9, 2026 at 7:00 PM CDT");
    expect(email.text).toContain("will be available to the public on Friday, October 9, 2026 at 7:00 PM CDT");
    expect(email.text).toContain("Before then it will not open");
    expect(email.html).toContain("Before then it will not open");
  });

  it("links the public page, with no sign-in link and no attachment", () => {
    const email = publicNoticeEmail({ ...base, releaseAt });
    expect(email.text).toContain(
      "https://app.example.com/westfield/meetings/11111111-2222-3333-4444-555555555555"
    );
    expect(email.text).not.toContain("/login");
    expect(email.attachments).toBeUndefined();
  });

  it("says it is available now when there is no hold or the moment has passed", () => {
    for (const r of [null, new Date("2026-10-01T00:00:00Z")]) {
      const email = publicNoticeEmail({ ...base, releaseAt: r });
      expect(email.subject).toBe("Agenda available: Regular Meeting (Monday, October 12, 2026)");
      expect(email.text).toContain("is now available to the public");
      expect(email.text).not.toContain("Before then");
    }
  });

  it("escapes district-supplied text in the HTML body", () => {
    const email = publicNoticeEmail({
      ...base,
      releaseAt,
      meetingTitle: "<script>x</script>",
      message: "a < b & \"c\"",
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.html).toContain("a &lt; b &amp; &quot;c&quot;");
  });

  it("prints the moment in the district's zone", () => {
    const instant = new Date("2026-10-09T23:00:00Z");
    expect(formatReleaseMoment(instant, "America/New_York")).toContain("7:00 PM EDT");
    expect(formatReleaseMoment(instant, "America/Los_Angeles")).toContain("4:00 PM PDT");
  });
});
