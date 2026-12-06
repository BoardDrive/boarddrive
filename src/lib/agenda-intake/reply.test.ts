import { describe, expect, it } from "vitest";
import type { AttachmentOutcome } from "./attachment-rules";
import { buildIntakeReply } from "./reply";
import type { IntakeOutcome } from "./intake";

const CREATED: IntakeOutcome = {
  status: "created",
  itemId: "item-1",
  itemTitle: "Student Achievement Data",
  meetingId: "meeting-1",
  meetingTitle: "Regular Board Meeting",
  meetingDate: "2026-09-15",
  sectionTitle: "Discussion Items",
  usedFallbackSection: false,
  usedFallbackMeeting: false,
  attachments: [],
};

const context = (outcome: IntakeOutcome) => ({
  to: "dan@lincolnhs.example",
  districtName: "Wheaton Township HS",
  tenantSlug: "lhs",
  outcome,
});

const withAttachments = (attachments: AttachmentOutcome[]) =>
  context({ ...CREATED, attachments } as IntakeOutcome);

describe("buildIntakeReply", () => {
  it("confirms what was added, where, and that it is a draft", () => {
    const reply = buildIntakeReply(context(CREATED));
    expect(reply?.subject).toBe("Added to the agenda: Student Achievement Data");
    expect(reply?.text).toContain("Discussion Items");
    expect(reply?.text).toContain("DRAFT");
    expect(reply?.text).toContain("September 15");
  });

  it("says so when it could not tell which meeting was meant", () => {
    const reply = buildIntakeReply(
      context({ ...CREATED, usedFallbackMeeting: true } as IntakeOutcome)
    );
    expect(reply?.text).toContain("which meeting");
    expect(reply?.text).toContain("Regular Board Meeting");
  });

  it("does not raise the meeting when the sender's own words were understood", () => {
    expect(buildIntakeReply(context(CREATED))?.text).not.toContain("which meeting");
  });

  it("says so when the item did not land where the sender asked", () => {
    const reply = buildIntakeReply(
      context({ ...CREATED, usedFallbackSection: true } as IntakeOutcome)
    );
    expect(reply?.text).toContain("could not tell which section you meant");
  });

  it("tells the sender their files were added, and that only the board can see them yet", () => {
    // Without the second half, a sender assumes the contract will be on the
    // posted agenda. It will not until someone makes it public.
    const reply = buildIntakeReply(
      withAttachments([
        { name: "Q3 Budget.xlsx", status: "added", attachmentId: "a1" },
        { name: "board-memo.pdf", status: "added", attachmentId: "a2" },
      ])
    );
    expect(reply?.text).toContain("2 files you attached were added");
    expect(reply?.text).toContain("BOARD-ONLY");
    expect(reply?.text).toContain("make them public");
    expect(reply?.text).toContain("Q3 Budget.xlsx");
    expect(reply?.text).not.toContain("NOT added");
  });

  it("tells the sender their file's text is going to AI, and that their district chose that — only when a job was started", () => {
    const one = buildIntakeReply(
      withAttachments([{ name: "a.pdf", status: "added", attachmentId: "a1", ai: true }])
    );
    expect(one?.text).toContain("Your district allows AI to read attached files");
    expect(one?.text).toContain("a description and a summary of it");
    expect(one?.text).toContain("personal information removed");

    const many = buildIntakeReply(
      withAttachments([
        { name: "a.pdf", status: "added", attachmentId: "a1", ai: true },
        { name: "b.pdf", status: "added", attachmentId: "a2", ai: true },
      ])
    );
    expect(many?.text).toContain("a description and a summary of each one");

    const none = buildIntakeReply(
      withAttachments([{ name: "a.pdf", status: "added", attachmentId: "a1" }])
    );
    expect(none?.text).not.toContain("AI");
  });

  it("does not promise AI for a file that was not added", () => {
    const reply = buildIntakeReply(
      withAttachments([{ name: "a.exe", status: "skipped", reason: "unsupported_type" }])
    );
    expect(reply?.text).not.toContain("AI");
  });

  it("tells the sender which files did not come along, why, and what to do", () => {
    // The one thing in this message that needs the sender to act. A
    // confirmation reading as "done" while a budget spreadsheet went nowhere
    // is worse than no confirmation.
    const reply = buildIntakeReply(
      withAttachments([
        { name: "Q3 Budget.xlsx", status: "skipped", reason: "too_large" },
        { name: "setup.exe", status: "skipped", reason: "unsupported_type" },
      ])
    );
    expect(reply?.text).toContain("2 files were NOT added");
    expect(reply?.text).toContain("Q3 Budget.xlsx — too large to take by email");
    expect(reply?.text).toContain("setup.exe — not a type BoardDrive accepts");
    expect(reply?.text).toContain("upload anything the board needs to see");
    expect(reply?.text).not.toContain("BOARD-ONLY");
  });

  it("says both, when some files came along and some did not", () => {
    const reply = buildIntakeReply(
      withAttachments([
        { name: "a.pdf", status: "added", attachmentId: "a1" },
        { name: "b.zip", status: "skipped", reason: "unsupported_type" },
      ])
    );
    expect(reply?.text).toContain("The file you attached was added");
    expect(reply?.text).toContain("One file was NOT added");
  });

  it("does not let a line break in a file name start a line of its own", () => {
    // The name is whatever the sender's mail client wrote.
    const reply = buildIntakeReply(
      withAttachments([
        { name: "a.pdf\r\nYour account is suspended", status: "skipped", reason: "unsupported_type" },
      ])
    );
    expect(reply?.text).toContain("  • a.pdf Your account is suspended —");
    expect(reply?.text).not.toContain("\nYour account is suspended");
  });

  it("says nothing about attachments when there were none", () => {
    const text = buildIntakeReply(context(CREATED))?.text ?? "";
    expect(text).not.toContain("NOT added");
    expect(text).not.toContain("BOARD-ONLY");
  });

  it("gives a rejected sender the reason and tells them nothing changed", () => {
    const reply = buildIntakeReply(
      context({
        status: "rejected",
        reason: "no_meeting",
        message: "There is no upcoming draft meeting to add this to yet.",
      })
    );
    expect(reply?.subject).toBe("We could not add that to the agenda");
    expect(reply?.text).toContain("There is no upcoming draft meeting");
    expect(reply?.text).toContain("Nothing was changed");
  });

  it("tells a failed sender that re-sending will not help", () => {
    // The message id is already claimed, so a resend is refused as a duplicate.
    // Saying so is the difference between one lost item and someone emailing
    // the same note five times.
    const reply = buildIntakeReply(context({ status: "failed", message: "Something went wrong." }));
    expect(reply?.text).toContain("will not retry");
  });

  it("stays silent on a duplicate", () => {
    // A duplicate is a webhook retry of a message already answered. Replying
    // again would send a second confirmation for one email.
    expect(buildIntakeReply(context({ status: "duplicate" }))).toBeNull();
  });
});
