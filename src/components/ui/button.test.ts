import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "./button";

// The attribute itself. A bare "disabled" would also match the `disabled:` Tailwind
// variants in the class string and pass vacuously.
const DISABLED_ATTR = /\sdisabled=""/;

const html = (props: Parameters<typeof Button>[0]) => renderToStaticMarkup(createElement(Button, props));

describe("Button loading", () => {
  it("renders exactly as before when not loading", () => {
    const out = html({ children: "Save" });
    expect(out).not.toContain("animate-spin");
    expect(out).not.toContain("aria-busy");
    expect(out).not.toContain("data-loading");
    expect(out).not.toMatch(DISABLED_ATTR);
    expect(out).toContain(">Save</button>");
  });

  it("shows a spinner, disables itself and sets aria-busy while loading", () => {
    const out = html({ loading: true, children: "Save" });
    expect(out).toContain("animate-spin");
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('data-loading="true"');
    expect(out).toMatch(DISABLED_ATTR);
    // The label stays: the spinner says it registered, the label says what for.
    expect(out).toContain("Save");
  });

  it("puts the spinner before the label", () => {
    const out = html({ loading: true, children: "Save" });
    expect(out.indexOf("animate-spin")).toBeLessThan(out.indexOf("Save"));
  });

  it("replaces the glyph of an icon-only button with the spinner", () => {
    const out = html({ loading: true, size: "icon", children: createElement("i", { "data-glyph": "x" }) });
    expect(out).toContain("animate-spin");
    expect(out).not.toContain("data-glyph");
  });

  it("stays disabled when the caller disabled it, loading or not", () => {
    expect(html({ disabled: true, children: "Save" })).toMatch(DISABLED_ATTR);
    expect(html({ disabled: true, loading: true, children: "Save" })).toMatch(DISABLED_ATTR);
  });
});

describe("Button asChild", () => {
  // Radix Slot refuses anything but a single child. This is the regression the
  // loading prop could most easily have caused (a spinner sibling = two children).
  it("renders the child element with the button classes, with no spinner or wrapper", () => {
    const out = html({ asChild: true, children: createElement("a", { href: "/x" }, "Go") });
    expect(out).toMatch(/^<a /);
    expect(out).toContain('href="/x"');
    expect(out).toContain('data-slot="button"');
    expect(out).toContain(">Go</a>");
    expect(out).not.toContain("animate-spin");
  });

  it("ignores loading, because the child is not ours to add a spinner to", () => {
    const out = html({ asChild: true, loading: true, children: createElement("a", { href: "/x" }, "Go") });
    expect(out).toMatch(/^<a /);
    expect(out).not.toContain("animate-spin");
    expect(out).not.toContain("aria-busy");
  });
});
