import { describe, expect, it } from "vitest";
import { bulletedTextToHtml, plainTextToParagraphHtml, sanitizeDescription, sanitizeRichTextForStorage } from "./sanitize-description";

/**
 * Two allowlists with different jobs, and the interesting failures are in
 * opposite directions:
 *
 *   - the storage list is applied on WRITE, so stripping too much silently
 *     destroys a district's agenda content with no way to get it back;
 *   - both lists are the barrier in front of a dangerouslySetInnerHTML, so
 *     keeping too much is a stored-XSS hole.
 *
 * So the storage tests assert BOTH that TipTap's real output survives intact
 * and that executable content does not.
 */

describe("sanitizeRichTextForStorage — keeps what the editor produces", () => {
  it.each([
    ["headings", "<h2>Budget</h2>"],
    ["blockquotes", "<blockquote><p>Quoted</p></blockquote>"],
    ["code blocks", "<pre><code>const x = 1;</code></pre>"],
    ["horizontal rules", "<hr />"],
    ["strikethrough", "<p><s>struck</s></p>"],
    ["underline", "<p><u>underlined</u></p>"],
    ["bold and italic", "<p><strong>b</strong><em>i</em></p>"],
    ["ordered lists", "<ol><li>one</li></ol>"],
    ["bullet lists", "<ul><li>one</li></ul>"],
    ["tables", "<table><tbody><tr><td>cell</td></tr></tbody></table>"],
  ])("preserves %s", (_label, html) => {
    // Normalized comparison: sanitize-html may close void tags differently.
    const out = sanitizeRichTextForStorage(html);
    const tags = (s: string) => (s.match(/<\/?([a-z0-9]+)/g) ?? []).sort();
    expect(tags(out)).toEqual(tags(html));
  });

  it("keeps TextAlign's inline style", () => {
    expect(sanitizeRichTextForStorage('<p style="text-align: center">hi</p>')).toContain(
      "text-align:center"
    );
  });

  it("keeps http, https and mailto links", () => {
    const out = sanitizeRichTextForStorage(
      '<p><a href="https://example.gov">a</a><a href="mailto:x@y.gov">b</a></p>'
    );
    expect(out).toContain("https://example.gov");
    expect(out).toContain("mailto:x@y.gov");
  });

  it("keeps table column spans", () => {
    const out = sanitizeRichTextForStorage(
      '<table><tbody><tr><td colspan="2" rowspan="3">c</td></tr></tbody></table>'
    );
    expect(out).toContain('colspan="2"');
    expect(out).toContain('rowspan="3"');
  });
});

describe("sanitizeRichTextForStorage — drops what the editor never produces", () => {
  it("removes script tags and their contents", () => {
    const out = sanitizeRichTextForStorage('<p>ok</p><script>alert(1)</script>');
    expect(out).not.toContain("script");
    expect(out).not.toContain("alert");
    expect(out).toContain("ok");
  });

  it.each([
    ["onerror on an image", '<img src=x onerror="alert(1)">'],
    ["onclick on a paragraph", '<p onclick="alert(1)">t</p>'],
    ["onload on an svg", '<svg onload="alert(1)"></svg>'],
    ["iframe", '<iframe src="https://evil.test"></iframe>'],
    ["object", '<object data="x"></object>'],
    ["embed", '<embed src="x">'],
    ["style element", "<style>body{display:none}</style>"],
    ["form", '<form action="/x"><input name="a"></form>'],
  ])("strips %s", (_label, html) => {
    const out = sanitizeRichTextForStorage(html);
    expect(out).not.toMatch(/on(error|click|load)\s*=/i);
    expect(out).not.toMatch(/<(script|iframe|object|embed|style|svg|form|img|input)\b/i);
  });

  it("drops javascript: and data: hrefs but keeps the link text", () => {
    const js = sanitizeRichTextForStorage('<p><a href="javascript:alert(1)">click</a></p>');
    expect(js).not.toContain("javascript:");
    expect(js).toContain("click");

    const data = sanitizeRichTextForStorage(
      '<p><a href="data:text/html;base64,PHNjcmlwdD4=">click</a></p>'
    );
    expect(data).not.toContain("data:text/html");
  });

  it("allows only the whitelisted style properties", () => {
    const out = sanitizeRichTextForStorage(
      '<p style="text-align: center; position: fixed; background: url(javascript:alert(1))">t</p>'
    );
    expect(out).toContain("text-align:center");
    expect(out).not.toContain("position");
    expect(out).not.toContain("javascript");
  });

  it("rejects a text-align value outside the known set", () => {
    const out = sanitizeRichTextForStorage('<p style="text-align: expression(alert(1))">t</p>');
    expect(out).not.toContain("expression");
  });

  it("passes null and undefined straight through", () => {
    expect(sanitizeRichTextForStorage(null)).toBeNull();
    expect(sanitizeRichTextForStorage(undefined)).toBeUndefined();
  });
});

describe("sanitizeDescription — the narrower viewer allowlist", () => {
  it("keeps the formatting the public agenda renders", () => {
    const out = sanitizeDescription("<p><strong>b</strong></p><ul><li>x</li></ul>");
    expect(out).toContain("<strong>");
    expect(out).toContain("<li>");
  });

  it("keeps headings", () => {
    const out = sanitizeDescription("<h1>A</h1><h2>B</h2><h3>C</h3>");
    expect(out).toContain("<h1>A</h1>");
    expect(out).toContain("<h2>B</h2>");
    expect(out).toContain("<h3>C</h3>");
  });

  it("keeps http, https and mailto anchors with their href/target/rel", () => {
    const out = sanitizeDescription(
      '<p><a href="https://example.gov" target="_blank" rel="noopener noreferrer nofollow">text</a></p>'
    );
    expect(out).toContain('href="https://example.gov"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain("text");
  });

  it("drops javascript: and data: hrefs but keeps the link text", () => {
    const js = sanitizeDescription('<p><a href="javascript:alert(1)">click</a></p>');
    expect(js).not.toContain("javascript:");
    expect(js).toContain("click");

    const data = sanitizeDescription(
      '<p><a href="data:text/html;base64,PHNjcmlwdD4=">click</a></p>'
    );
    expect(data).not.toContain("data:text/html");
  });

  it("strips scripts and event handlers", () => {
    const out = sanitizeDescription('<p onclick="alert(1)">t</p><script>alert(1)</script>');
    expect(out).not.toContain("onclick");
    expect(out).not.toContain("script");
  });

  it("still allows no image or script sink", () => {
    const out = sanitizeDescription('<img src=x onerror="alert(1)"><p>t</p>');
    expect(out).not.toMatch(/<img/i);
    expect(out).toContain("t");
  });
});

describe("plainTextToParagraphHtml — wraps AI plain prose into paragraph HTML", () => {
  it("wraps a single paragraph", () => {
    expect(plainTextToParagraphHtml("Hello board.")).toBe("<p>Hello board.</p>");
  });

  it("splits blank-line-separated text into multiple paragraphs", () => {
    const out = plainTextToParagraphHtml("First paragraph.\n\nSecond paragraph.");
    expect(out).toBe("<p>First paragraph.</p><p>Second paragraph.</p>");
  });

  it("escapes HTML special characters instead of interpreting them as tags", () => {
    const out = plainTextToParagraphHtml("Approve <Acme & Co> contract.");
    expect(out).toBe("<p>Approve &lt;Acme &amp; Co&gt; contract.</p>");
  });

  it("converts a lone newline within a paragraph to a line break", () => {
    expect(plainTextToParagraphHtml("Line one.\nLine two.")).toBe("<p>Line one.<br>Line two.</p>");
  });

  it("returns an empty string for blank input", () => {
    expect(plainTextToParagraphHtml("")).toBe("");
    expect(plainTextToParagraphHtml("   \n\n  ")).toBe("");
  });

  it("produces HTML the storage sanitizer keeps intact", () => {
    const html = plainTextToParagraphHtml("First.\n\nSecond.");
    expect(sanitizeRichTextForStorage(html)).toBe(html);
  });
});

describe("bulletedTextToHtml — opening sentence plus bullets", () => {
  it("renders a lead sentence followed by a list", () => {
    const html = bulletedTextToHtml("Approve the contract.\n- Costs $5,000.\n- Starts July 1.");
    expect(html).toBe(
      "<p>Approve the contract.</p><ul><li><p>Costs $5,000.</p></li><li><p>Starts July 1.</p></li></ul>"
    );
  });

  it("leaves a lone sentence as a single paragraph", () => {
    expect(bulletedTextToHtml("Informational update only.")).toBe("<p>Informational update only.</p>");
  });

  it("accepts • and * markers and a blank line before the list", () => {
    expect(bulletedTextToHtml("Lead.\n\n• One.\n* Two.")).toBe(
      "<p>Lead.</p><ul><li><p>One.</p></li><li><p>Two.</p></li></ul>"
    );
  });

  it("escapes HTML and does not treat a hyphenated word as a bullet", () => {
    expect(bulletedTextToHtml("Re-bid <now>.\n- A & B")).toBe(
      "<p>Re-bid &lt;now&gt;.</p><ul><li><p>A &amp; B</p></li></ul>"
    );
  });

  it("returns an empty string for blank input", () => {
    expect(bulletedTextToHtml("  \n\n ")).toBe("");
  });

  it("produces HTML the storage sanitizer keeps intact", () => {
    const html = bulletedTextToHtml("Lead.\n- One.\n- Two.");
    expect(sanitizeRichTextForStorage(html)).toBe(html);
  });
});
