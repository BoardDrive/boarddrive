import { describe, expect, it } from "vitest";
import { normalizeLinkInput, parseHttpUrl } from "./url";

describe("normalizeLinkInput", () => {
  it("adds https:// to what people actually type", () => {
    expect(normalizeLinkInput("www.example.com")).toBe("https://www.example.com");
    expect(normalizeLinkInput("  example.com/agenda ")).toBe("https://example.com/agenda");
    expect(normalizeLinkInput("//example.com")).toBe("https://example.com");
  });

  it("treats host:port as a host, not a scheme", () => {
    expect(normalizeLinkInput("example.com:8080/x")).toBe("https://example.com:8080/x");
    expect(normalizeLinkInput("localhost:3000")).toBe("https://localhost:3000");
  });

  it("leaves a real scheme alone", () => {
    expect(normalizeLinkInput("http://example.com")).toBe("http://example.com");
    expect(normalizeLinkInput("HTTPS://example.com")).toBe("HTTPS://example.com");
  });

  it("does not launder schemes the server must still refuse", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "mailto:a@b.co"]) {
      expect(parseHttpUrl(normalizeLinkInput(bad)), bad).toBeNull();
    }
  });

  it("returns empty for empty input", () => {
    expect(normalizeLinkInput("   ")).toBe("");
  });
});
