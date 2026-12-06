import { describe, expect, it } from "vitest";
import {
  boardNoticeActionUrl,
  boardNoticeEmail,
  boardNoticeFileName,
  boardNoticeLoginUrl,
  isBoardNoticeAction,
} from "./board-notice";

const base = {
  to: "member@example.org",
  recipientName: "Pat Lee",
  districtName: "Westfield D200",
  meetingTitle: "Regular Meeting",
  meetingDate: "2026-10-12",
  meetingTime: "7:00 PM",
  meetingLocation: "Board Room",
  meetingId: "11111111-2222-3333-4444-555555555555",
  meetingStatus: "PUBLISHED" as const,
  baseUrl: "https://app.example.com",
  tenantSlug: "westfield",
};

describe("board notice links", () => {
  it("sends sign-in to the district's own login door", () => {
    expect(boardNoticeLoginUrl(base.baseUrl, "westfield")).toBe(
      "https://app.example.com/westfield/login"
    );
    expect(boardNoticeLoginUrl(base.baseUrl, null)).toBe("https://app.example.com/login");
  });

  it("deep-links each action through the dashboard, not the API route", () => {
    const url = new URL(boardNoticeActionUrl(base.baseUrl, "westfield", base.meetingId, "podcast"));
    expect(url.pathname).toBe("/westfield/dashboard");
    expect(url.searchParams.get("meeting")).toBe(base.meetingId);
    expect(url.searchParams.get("open")).toBe("podcast");
  });

  it("recognises only the four actions", () => {
    expect(isBoardNoticeAction("agenda")).toBe(true);
    expect(isBoardNoticeAction("call")).toBe(true);
    expect(isBoardNoticeAction("delete")).toBe(false);
    expect(isBoardNoticeAction(null)).toBe(false);
  });
});

describe("boardNoticeEmail", () => {
  it("includes a link per granted action and none for the rest", () => {
    const email = boardNoticeEmail({ ...base, actions: ["agenda", "summary"] });
    expect(email.text).toContain("open=agenda");
    expect(email.text).toContain("open=summary");
    expect(email.text).not.toContain("open=podcast");
    expect(email.text).not.toContain("open=call");
    expect(email.html).toContain("Print the AI summary");
    expect(email.html).not.toContain("Request a Phone Briefing");
  });

  it("always carries the sign-in link", () => {
    const email = boardNoticeEmail({ ...base, actions: [] });
    expect(email.text).toContain("https://app.example.com/westfield/login");
    expect(email.html).toContain("https://app.example.com/westfield/login");
  });

  it("formats the date without UTC drift", () => {
    const email = boardNoticeEmail({ ...base, actions: ["agenda"] });
    expect(email.subject).toContain("October 12, 2026");
  });

  it("escapes the sender's note and meeting title in HTML", () => {
    const email = boardNoticeEmail({
      ...base,
      meetingTitle: "Budget <Hearing>",
      message: "<script>alert(1)</script>",
      actions: ["agenda"],
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.html).toContain("Budget &lt;Hearing&gt;");
  });

  it("says a published agenda is published", () => {
    const email = boardNoticeEmail({ ...base, actions: ["agenda"] });
    expect(email.subject).toMatch(/^Agenda published:/);
    expect(email.html).toContain("has been published");
    expect(email.html).not.toContain("draft agenda");
    // No status pill: the subject and first line already say it.
    expect(email.text).not.toContain("Status:");
    expect(email.html).not.toMatch(/>\s*Published\s*</);
    expect(email.html).not.toContain("uppercase");
  });

  it("says a review agenda is a draft that may change", () => {
    const email = boardNoticeEmail({ ...base, meetingStatus: "REVIEW", actions: ["agenda"] });
    expect(email.subject).toMatch(/^Agenda ready for board review:/);
    expect(email.text).toContain("has not been published yet");
    expect(email.html).not.toContain("has been published");
    // Said in the subject and first line; no status pill in either status.
    expect(email.text).not.toContain("Status:");
    expect(email.html).not.toContain("uppercase");
    expect(email.html).not.toContain("#fef3c7");
  });

  it("warns the reader when the full board agenda is attached", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda"],
      agenda: "board-full",
      attached: ["agenda"],
    });
    expect(email.text).toContain("The board agenda is attached as a PDF.");
    expect(email.text).toContain("closed-session items and staff notes");
    expect(email.html).toContain("please don&#39;t forward it");
  });

  it("names both files, in the plural, when agenda and summary are attached", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda"],
      agenda: "board-full",
      attached: ["agenda", "summary"],
    });
    expect(email.text).toContain("The board agenda and AI summary are attached as PDFs.");
    expect(email.text).toContain("please don't forward them");
  });

  it("does not claim the summary carries staff notes", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda"],
      agenda: "board-full",
      attached: ["summary"],
    });
    expect(email.text).toContain("The AI summary is attached as a PDF.");
    expect(email.text).toContain("closed-session items,");
    expect(email.text).not.toContain("staff notes");
  });

  it("says an open-session attachment is partial", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda"],
      agenda: "board-open",
      attached: ["agenda", "summary"],
    });
    expect(email.text).toContain("open session only");
    expect(email.text).toContain("The full versions, with closed session, are in the app.");
    expect(email.text).not.toContain("forward");
  });

  it("says nothing about attachments when there are none", () => {
    for (const attached of [undefined, null, []]) {
      const email = boardNoticeEmail({ ...base, actions: ["agenda"], attached });
      expect(email.text).not.toContain("attached as");
    }
  });

  it("a review notice can carry the board agenda and still reads as a draft", () => {
    const email = boardNoticeEmail({
      ...base,
      meetingStatus: "REVIEW",
      actions: ["agenda"],
      agenda: "board-full",
      attached: ["agenda"],
    });
    expect(email.subject).toMatch(/^Agenda ready for board review:/);
    expect(email.text).toContain("The board agenda is attached as a PDF.");
    expect(email.text).not.toContain("open=agenda"); // attached, so not linked too
    expect(email.text).not.toContain("open=summary");
  });

  it("does not link a document that is attached", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda", "summary", "podcast", "call"],
      agenda: "board-full",
      attached: ["agenda", "summary"],
    });
    expect(email.text).not.toContain("open=agenda");
    expect(email.text).not.toContain("open=summary");
    expect(email.html).not.toContain("Print the agenda");
    expect(email.html).not.toContain("Print the AI summary");
  });

  it("keeps the links to what is not attached", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda", "summary", "podcast", "call"],
      agenda: "board-full",
      attached: ["agenda"],
    });
    expect(email.text).not.toContain("open=agenda");
    expect(email.text).toContain("open=summary");
    expect(email.text).toContain("open=podcast");
    expect(email.text).toContain("open=call");
  });

  it("links the agenda as before when nothing is attached", () => {
    const email = boardNoticeEmail({ ...base, actions: ["agenda"] });
    expect(email.text).toContain("open=agenda");
    expect(email.html).toContain("Print the agenda");
  });

  it("with nothing left to link, keeps sign-in and drops the sign-in-first line", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda"],
      agenda: "board-full",
      attached: ["agenda"],
    });
    expect(email.text).toContain("Sign in: https://app.example.com/westfield/login");
    expect(email.text).not.toContain("Each link asks you to sign in");
    expect(email.html).not.toContain("Each link asks you to sign in");
    expect(email.html).toContain("Sign in</a>");
  });

  it("names the public agenda, with no forwarding caveat, when it is attached alone", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda"],
      agenda: "public",
      attached: ["agenda"],
    });
    expect(email.text).toContain("The public agenda is attached as a PDF.");
    expect(email.text).not.toContain("board agenda");
    expect(email.text).not.toContain("closed session");
    expect(email.text).not.toContain("forward");
  });

  it("says the summary beside a public agenda is open session only", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda"],
      agenda: "public",
      attached: ["agenda", "summary"],
    });
    expect(email.text).toContain("The public agenda and AI summary are attached as PDFs, open session only.");
  });

  it("points the agenda link at the public agenda when that is the choice", () => {
    const email = boardNoticeEmail({ ...base, actions: ["agenda", "summary"], agenda: "public" });
    expect(email.text).toContain("version=public");
    expect(email.html).toContain("The public agenda as a PDF");
    // Only the agenda link carries it.
    const summaryLine = (email.text ?? "").split("\n").find((l) => l.includes("open=summary")) ?? "";
    expect(summaryLine).not.toContain("version=");
  });

  it("leaves the agenda link on the board agenda for either board choice", () => {
    for (const agenda of ["board-open", "board-full"] as const) {
      const email = boardNoticeEmail({ ...base, actions: ["agenda"], agenda });
      expect(email.text).toContain("open=agenda");
      expect(email.text).not.toContain("version=public");
      expect(email.html).toContain("The board agenda as a PDF");
    }
  });

  it("styles the location exactly like the date and time line above it", () => {
    const email = boardNoticeEmail({ ...base, actions: ["agenda"] });
    const m = email.html!.match(
      /<p style="([^"]*)">[^<]*7:00 PM<\/p>\s*<p style="([^"]*)">Board Room<\/p>/
    );
    expect(m).not.toBeNull();
    expect(m![2]).toBe(m![1]);
    expect(m![2]).not.toContain("color");
  });

  it("shows the attachment note as a plain paragraph: no icon, no tile", () => {
    const email = boardNoticeEmail({
      ...base,
      actions: ["agenda"],
      agenda: "board-full",
      attached: ["agenda"],
    });
    const note = email.html!.match(/<p[^>]*>[^<]*attached as a PDF[^<]*<\/p>/)?.[0] ?? "";
    expect(note).not.toBe("");
    expect(note).not.toContain("&#128206;");
    expect(note).not.toContain("background");
    expect(note).not.toContain("padding");
    expect(email.html).not.toContain("\u{1F4CE}");
  });
});

describe("boardNoticeFileName", () => {
  const meeting = { date: "2026-10-12", title: "Regular Meeting" };

  it("leads with what the document is, then the date and title", () => {
    expect(boardNoticeFileName("agenda", meeting, "board-full")).toBe(
      "Board-Agenda-2026-10-12-Regular-Meeting.pdf"
    );
    expect(boardNoticeFileName("summary", meeting, "board-full")).toBe(
      "Summary-2026-10-12-Regular-Meeting.pdf"
    );
  });

  it("puts Open-Session up front too, since that is the part that must not be cut off", () => {
    expect(boardNoticeFileName("agenda", meeting, "board-open")).toBe(
      "Board-Agenda-Open-Session-2026-10-12-Regular-Meeting.pdf"
    );
    expect(boardNoticeFileName("summary", meeting, "board-open")).toBe(
      "Summary-Open-Session-2026-10-12-Regular-Meeting.pdf"
    );
  });

  it("calls the public agenda plain Agenda, and its summary open session", () => {
    expect(boardNoticeFileName("agenda", meeting, "public")).toBe(
      "Agenda-2026-10-12-Regular-Meeting.pdf"
    );
    expect(boardNoticeFileName("summary", meeting, "public")).toBe(
      "Summary-Open-Session-2026-10-12-Regular-Meeting.pdf"
    );
  });

  it("cleans a title with punctuation into one tidy slug", () => {
    expect(
      boardNoticeFileName("agenda", { date: "2026-10-12", title: "  Budget & Hearing (Special)! " }, "board-full")
    ).toBe("Board-Agenda-2026-10-12-Budget-Hearing-Special.pdf");
  });

  it("never yields an empty title segment", () => {
    expect(boardNoticeFileName("summary", { date: "2026-10-12", title: "***" }, "board-full")).toBe(
      "Summary-2026-10-12-Meeting.pdf"
    );
  });
});
