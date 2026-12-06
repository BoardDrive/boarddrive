import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SubmitButton } from "./submit-button";

// The attribute itself. A bare "disabled" would also match the `disabled:` Tailwind
// variants in the class string and pass vacuously.
const DISABLED_ATTR = /\sdisabled=""/;

// Rendered outside a <form>, useFormStatus reports `pending: false`, which is
// the resting state. The pending branch needs a live form submission and is
// exercised in the browser.
describe("SubmitButton (resting)", () => {
  it("is an ordinary submit button that forwards className and style", () => {
    const out = renderToStaticMarkup(
      createElement(
        SubmitButton,
        { className: "w-full", style: { color: "red" }, pendingLabel: "Sending…" },
        "Send sign-in link",
      ),
    );
    expect(out).toContain('type="submit"');
    expect(out).toContain('class="w-full"');
    expect(out).toContain("color:red");
    expect(out).toContain(">Send sign-in link</button>");
    expect(out).not.toContain("animate-spin");
    expect(out).not.toContain("Sending…");
    expect(out).not.toContain("aria-busy");
  });

  it("honours a caller's disabled", () => {
    const out = renderToStaticMarkup(createElement(SubmitButton, { disabled: true }, "Go"));
    expect(out).toMatch(DISABLED_ATTR);
  });
});
