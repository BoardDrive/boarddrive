import { describe, expect, it } from "vitest";
import { parseEditorUrl } from "./editor-url";

describe("parseEditorUrl", () => {
  it("reads the agenda editor", () => {
    expect(parseEditorUrl("/board/meetings/abc-123/edit")).toEqual({
      kind: "meeting",
      prefix: "/board",
      meetingId: "abc-123",
    });
    expect(parseEditorUrl("/board/meetings/abc-123/edit/")).not.toBeNull();
  });

  it("reads the item editor", () => {
    expect(parseEditorUrl("/board/meetings/m1/items/i1")).toEqual({
      kind: "item",
      prefix: "/board",
      meetingId: "m1",
      itemId: "i1",
    });
  });

  it("leaves the demo to its fetch shim", () => {
    expect(parseEditorUrl("/demo/meetings/demo-meeting-regular/edit")).toBeNull();
    expect(parseEditorUrl("/demo/meetings/m1/items/i1")).toBeNull();
  });

  it("ignores every other page", () => {
    for (const path of [
      "/board/dashboard",
      "/board/meetings/m1",
      "/board/meetings/m1/minutes-review",
      "/board/meetings/m1/items",
      "/meetings/m1/edit",
      "/board/meetings/m1/edit/extra",
      "/board/meetings/%E0%A4%A/edit",
    ]) {
      expect(parseEditorUrl(path), path).toBeNull();
    }
  });
});
