import { describe, expect, it } from "vitest";
import {
  HTML_PASTE_CDN_HOSTS,
  HTML_PASTE_MAX_BYTES,
  HtmlPasteValidationError,
  htmlPasteContentSecurityPolicy,
  sanitizeHtmlPaste,
} from "@/lib/html-paste";

// The sanitizer is deliberately permissive: a pasted chart runs inside a
// sandboxed, null-origin iframe under htmlPasteContentSecurityPolicy(), and
// that is the control. What the sanitizer itself guarantees is narrower —
// the size cap, no script or stylesheet loaded from a host off the CDN
// allowlist, and no javascript: URLs. These tests pin both halves.

const clean = (html: string) => sanitizeHtmlPaste(html).html;

describe("sanitizeHtmlPaste — input validation", () => {
  it("rejects empty and whitespace-only input", () => {
    expect(() => sanitizeHtmlPaste("")).toThrow(HtmlPasteValidationError);
    expect(() => sanitizeHtmlPaste("  \n\t ")).toThrow("HTML content is empty");
  });

  it("rejects a non-string at runtime (JSON bodies are untyped)", () => {
    expect(() => sanitizeHtmlPaste(undefined as unknown as string)).toThrow(
      HtmlPasteValidationError,
    );
    expect(() => sanitizeHtmlPaste(42 as unknown as string)).toThrow(
      HtmlPasteValidationError,
    );
  });

  it("accepts input of exactly the byte cap", () => {
    const html = "a".repeat(HTML_PASTE_MAX_BYTES);
    expect(sanitizeHtmlPaste(html).byteLength).toBe(HTML_PASTE_MAX_BYTES);
  });

  it("rejects input one byte over the cap", () => {
    expect(() => sanitizeHtmlPaste("a".repeat(HTML_PASTE_MAX_BYTES + 1))).toThrow(
      `HTML content exceeds ${HTML_PASTE_MAX_BYTES} bytes`,
    );
  });

  it("measures the cap in UTF-8 bytes, not characters", () => {
    // Two bytes per character: under the cap in .length, over it in bytes.
    const html = "é".repeat(HTML_PASTE_MAX_BYTES / 2 + 1);
    expect(html.length).toBeLessThan(HTML_PASTE_MAX_BYTES);
    expect(() => sanitizeHtmlPaste(html)).toThrow(HtmlPasteValidationError);
  });

  it("reports the byte length of the cleaned output", () => {
    const result = sanitizeHtmlPaste(
      '<p>café</p><script src="https://evil.example/x.js"></script>',
    );
    expect(result.html).toBe("<p>café</p><script></script>");
    expect(result.byteLength).toBe(Buffer.byteLength(result.html, "utf8"));
  });
});

describe("sanitizeHtmlPaste — external scripts", () => {
  it("keeps a script from every allowlisted CDN host over https", () => {
    for (const host of HTML_PASTE_CDN_HOSTS) {
      const tag = `<script src="https://${host}/lib.js"></script>`;
      expect(clean(tag)).toBe(tag);
    }
  });

  it("matches the host case-insensitively", () => {
    const tag = '<script src="https://CDN.JSDELIVR.NET/npm/x.js"></script>';
    expect(clean(tag)).toBe(tag);
  });

  it("strips a script from a host off the allowlist, body and all", () => {
    expect(clean('<script src="https://evil.example/x.js">alert(1)</script>')).toBe(
      "<script></script>",
    );
  });

  it("strips an allowlisted host served over plain http", () => {
    expect(clean('<script src="http://cdn.jsdelivr.net/x.js"></script>')).toBe(
      "<script></script>",
    );
  });

  it("does not treat a lookalike suffix or subdomain as allowlisted", () => {
    expect(
      clean('<script src="https://cdn.jsdelivr.net.evil.example/x.js"></script>'),
    ).toBe("<script></script>");
    expect(clean('<script src="https://evil.unpkg.com/x.js"></script>')).toBe(
      "<script></script>",
    );
  });

  it("strips a src that is not a parseable URL", () => {
    expect(clean('<script src="//cdn.jsdelivr.net/x.js"></script>')).toBe(
      "<script></script>",
    );
    expect(clean('<script src="lib.js"></script>')).toBe("<script></script>");
  });

  it("keeps inline scripts — the sandboxed iframe, not the sanitizer, contains them", () => {
    expect(clean("<script>draw()</script>")).toBe("<script>draw()</script>");
  });
});

describe("sanitizeHtmlPaste — stylesheets", () => {
  it("keeps a stylesheet from an allowlisted host", () => {
    const tag =
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Inter" />';
    expect(clean(tag)).toBe(tag);
  });

  it("strips a stylesheet from a host off the allowlist", () => {
    expect(clean('<link rel="stylesheet" href="https://evil.example/a.css">')).toBe(
      "<link />",
    );
  });

  it("reads rel case-insensitively and as a token list", () => {
    expect(clean('<link rel="Stylesheet" href="https://evil.example/a.css">')).toBe(
      "<link />",
    );
    expect(
      clean('<link rel="alternate stylesheet" href="https://evil.example/a.css">'),
    ).toBe("<link />");
  });

  it("strips a stylesheet link with no href", () => {
    expect(clean('<link rel="stylesheet">')).toBe("<link />");
  });

  it("leaves non-stylesheet links alone", () => {
    const tag = '<link rel="icon" href="https://example.org/i.png" />';
    expect(clean(tag)).toBe(tag);
  });
});

describe("sanitizeHtmlPaste — URL schemes", () => {
  it("drops a javascript: href", () => {
    expect(clean('<a href="javascript:alert(1)">x</a>')).toBe("<a>x</a>");
  });

  it("keeps https and mailto links", () => {
    expect(clean('<a href="https://example.org">x</a>')).toBe(
      '<a href="https://example.org">x</a>',
    );
    expect(clean('<a href="mailto:clerk@example.org">x</a>')).toBe(
      '<a href="mailto:clerk@example.org">x</a>',
    );
  });

  it("keeps data: images (charts are often inlined PNGs)", () => {
    expect(clean('<img src="data:image/png;base64,AAAA">')).toBe(
      '<img src="data:image/png;base64,AAAA" />',
    );
  });

  it("keeps SVG markup intact", () => {
    expect(clean('<svg viewBox="0 0 1 1"><circle r="1"/></svg>')).toBe(
      '<svg viewbox="0 0 1 1"><circle r="1"></circle></svg>',
    );
  });
});

describe("htmlPasteContentSecurityPolicy", () => {
  const directives = new Map(
    htmlPasteContentSecurityPolicy()
      .split("; ")
      .map((d) => {
        const [name, ...values] = d.split(" ");
        return [name, values] as const;
      }),
  );

  it("sandboxes with scripts only — never allow-same-origin", () => {
    expect(directives.get("sandbox")).toEqual(["allow-scripts"]);
    expect(htmlPasteContentSecurityPolicy()).not.toContain("allow-same-origin");
  });

  it("denies by default and blocks network exfiltration", () => {
    expect(directives.get("default-src")).toEqual(["'none'"]);
    expect(directives.get("connect-src")).toEqual(["'none'"]);
    expect(directives.get("form-action")).toEqual(["'none'"]);
    expect(directives.get("frame-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'none'"]);
  });

  it("may only be framed by the app itself", () => {
    expect(directives.get("frame-ancestors")).toEqual(["'self'"]);
  });

  it("allows scripts and styles from exactly the sanitizer's CDN hosts", () => {
    const cdn = HTML_PASTE_CDN_HOSTS.map((h) => `https://${h}`);
    expect(directives.get("script-src")).toEqual(["'unsafe-inline'", ...cdn]);
    expect(directives.get("style-src")).toEqual(["'unsafe-inline'", ...cdn]);
    expect(directives.get("font-src")).toEqual(["data:", ...cdn]);
  });
});
