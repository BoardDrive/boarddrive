import { describe, expect, it } from "vitest";
import { driveFileIdFromXhr } from "./resumable-upload-client";

function mockXhr(parts: { responseText?: string; location?: string | null }): XMLHttpRequest {
  return {
    responseText: parts.responseText ?? "",
    getResponseHeader: (name: string) =>
      name.toLowerCase() === "location" ? parts.location ?? null : null,
  } as XMLHttpRequest;
}

describe("driveFileIdFromXhr", () => {
  it("reads id from JSON body", () => {
    const xhr = mockXhr({ responseText: '{"id":"abc123","name":"policy.pdf"}' });
    expect(driveFileIdFromXhr(xhr)).toBe("abc123");
  });

  it("reads id from Location header when body is empty", () => {
    const xhr = mockXhr({
      responseText: "",
      location: "https://www.googleapis.com/drive/v3/files/xyz789",
    });
    expect(driveFileIdFromXhr(xhr)).toBe("xyz789");
  });

  it("returns null when neither body nor Location has an id", () => {
    const xhr = mockXhr({ responseText: "", location: null });
    expect(driveFileIdFromXhr(xhr)).toBeNull();
  });
});
