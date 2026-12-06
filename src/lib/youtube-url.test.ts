import { describe, expect, it } from "vitest";
import { parseYoutubeUrl } from "./youtube-url";

describe("parseYoutubeUrl", () => {
  it("accepts watch, short, and nocookie hosts", () => {
    const watch = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const short = "https://youtu.be/dQw4w9WgXcQ";
    const mobile = "https://m.youtube.com/watch?v=dQw4w9WgXcQ";
    const nocookie = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ";
    expect(parseYoutubeUrl(watch)).toBe(watch);
    expect(parseYoutubeUrl(short)).toBe(short);
    expect(parseYoutubeUrl(mobile)).toBe(mobile);
    expect(parseYoutubeUrl(nocookie)).toBe(nocookie);
  });

  it("rejects non-YouTube hosts and credentialed URLs", () => {
    expect(parseYoutubeUrl("https://example.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseYoutubeUrl("https://youtube.com.evil.example/watch")).toBeNull();
    expect(parseYoutubeUrl("http://127.0.0.1/latest/meta-data")).toBeNull();
    expect(parseYoutubeUrl("https://user:pass@youtube.com/watch?v=x")).toBeNull();
    expect(parseYoutubeUrl("javascript:alert(1)")).toBeNull();
    expect(parseYoutubeUrl("not a url")).toBeNull();
  });
});
