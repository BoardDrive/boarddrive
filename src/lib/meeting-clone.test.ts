import { describe, expect, it } from "vitest";
import { cloneItemValues, cloneSectionValues, escapeHtml } from "./meeting-clone";

const section = {
  title: "Closed Session",
  description: "Personnel",
  motion: null,
  sortOrder: 6,
  isPrivate: false,
  descriptionIsPrivate: true,
};

describe("cloneSectionValues", () => {
  it("carries both privacy flags", () => {
    const row = cloneSectionValues("m2", { ...section, isPrivate: true });
    expect(row).toMatchObject({ meetingId: "m2", isPrivate: true, descriptionIsPrivate: true });
  });

  it("does not turn a private description public when only the description was private", () => {
    expect(cloneSectionValues("m2", section).descriptionIsPrivate).toBe(true);
  });

  it("keeps a public section public", () => {
    expect(cloneSectionValues("m2", { ...section, isPrivate: false, descriptionIsPrivate: false })).toMatchObject({
      isPrivate: false,
      descriptionIsPrivate: false,
    });
  });
});

describe("cloneItemValues", () => {
  const item = { title: "Student matter", description: "d", recommendedAction: null, sortOrder: 1, isPrivate: true };

  it("keeps a private item private, even inside a public section", () => {
    expect(cloneItemValues("s2", item, [], "u1").isPrivate).toBe(true);
  });

  it("keeps a public item public", () => {
    expect(cloneItemValues("s2", { ...item, isPrivate: false }, [], "u1").isPrivate).toBe(false);
  });

  it("is a ready draft owned by the cloner", () => {
    expect(cloneItemValues("s2", item, [], "u1")).toMatchObject({
      sectionId: "s2",
      status: "READY_TO_PUBLISH",
      createdBy: "u1",
      recommendedAction: "",
    });
  });

  it("lists only public attachments, and escapes their names and notes", () => {
    const out = cloneItemValues(
      "s2",
      { ...item, isPrivate: false, description: "" },
      [
        { fileName: "<img src=x onerror=alert(1)>.pdf", description: 'a "note" & more', mimeType: "application/pdf", isPrivate: false },
        { fileName: "secret.pdf", description: null, mimeType: "application/pdf", isPrivate: true },
        { fileName: "https://x.example", description: null, mimeType: "text/html", isPrivate: false },
      ],
      "u1"
    ).description!;
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;.pdf");
    expect(out).toContain("a &quot;note&quot; &amp; more");
    expect(out).toContain("<li>(link)</li>");
    expect(out).not.toContain("secret.pdf");
    expect(out).not.toContain("<img");
  });

  it("appends the list after existing description text", () => {
    const out = cloneItemValues(
      "s2",
      { ...item, isPrivate: false, description: "<p>Hi</p>" },
      [{ fileName: "a.pdf", description: null, mimeType: "application/pdf", isPrivate: false }],
      "u1"
    ).description!;
    expect(out.startsWith("<p>Hi</p><p>===== Prior attachments:")).toBe(true);
  });
});

describe("escapeHtml", () => {
  it("escapes the four characters that matter in markup", () => {
    expect(escapeHtml(`<a href="x">&</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
  });
});
