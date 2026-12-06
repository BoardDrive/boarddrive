import { describe, expect, it } from "vitest";

import { MIN_CONTENT_WIDTH, navMustCollapseFor } from "./use-nav-room";
import { NAV_PRIMARY_WIDTH } from "./nav-theme";

/**
 * The rule both left drawers share. Its whole job is that they agree — if the
 * quality review and the agenda quick view ever answer this differently at
 * the same width, toggling between them moves the nav, which is the thing
 * this replaced.
 */

const PANEL = 440;
/** The width at which a 440px panel exactly fits with the nav expanded. */
const FITS_AT = NAV_PRIMARY_WIDTH + PANEL + MIN_CONTENT_WIDTH; // 1290

describe("navMustCollapseFor", () => {
  it("keeps the nav on a normal laptop and up", () => {
    for (const w of [1366, 1440, 1536, 1920, 2560]) {
      expect(navMustCollapseFor(PANEL, w)).toBe(false);
    }
  });

  it("collapses only where the page would be squeezed", () => {
    for (const w of [1024, 1152, 1280]) {
      expect(navMustCollapseFor(PANEL, w)).toBe(true);
    }
  });

  it("is exact at the boundary", () => {
    expect(navMustCollapseFor(PANEL, FITS_AT)).toBe(false);
    expect(navMustCollapseFor(PANEL, FITS_AT - 1)).toBe(true);
  });

  it("gives a narrower panel more room before collapsing", () => {
    // The old 288px quick view fits where the 440px one does not.
    expect(navMustCollapseFor(288, 1280)).toBe(false);
    expect(navMustCollapseFor(440, 1280)).toBe(true);
  });

  it("never collapses when there is no window to measure", () => {
    expect(navMustCollapseFor(PANEL, Number.POSITIVE_INFINITY)).toBe(false);
  });
});
