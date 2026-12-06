import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LIST_TEXT_INDENT_PT, MINUTES_POINT_SIZE, MINUTES_RENDERED_LINE_HEIGHT } from "./text-sizes";

// globals.css cannot import the constants, so this keeps the finalized
// editor's copies of them in step with the PDF's.
const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("finalized minutes text", () => {
  it("sets Google Docs' 1.15 as the size multiple a browser and react-pdf use", () => {
    expect(MINUTES_RENDERED_LINE_HEIGHT).toBeCloseTo(1.3225, 4);
    expect(rule(".minutes-final-body")).toContain(`line-height: ${MINUTES_RENDERED_LINE_HEIGHT.toFixed(4)};`);
  });

  it("indents list text to Google Docs' 0.5 inch in the editor too", () => {
    expect(rule(".minutes-final-body .ProseMirror ul")).toContain(
      `padding-left: calc(1em * ${LIST_TEXT_INDENT_PT} / ${MINUTES_POINT_SIZE});`,
    );
  });

  it("draws the editor in Arial, with Arimo where Arial is missing", () => {
    expect(rule(".minutes-final-sheet")).toMatch(/font-family: Arial, Arimo,/);
  });
});
