import { describe, expect, it } from "vitest";
import { railDatesStayFolded } from "@/lib/nav-rail-crowding";

/**
 * The property worth pinning is not "folds when it overflows" — it is that it
 * cannot oscillate. Folding the stack removes the very overflow that caused
 * the fold, so a symmetric rule unfolds on the next measurement and the stack
 * flickers for as long as the window sits at that height.
 */

const DATES = 96;

describe("railDatesStayFolded", () => {
  it("leaves the dates alone while the nav fits", () => {
    expect(
      railDatesStayFolded(false, { clientHeight: 800, scrollHeight: 640, datesHeight: DATES })
    ).toBe(false);
  });

  it("folds as soon as the nav overflows", () => {
    expect(
      railDatesStayFolded(false, { clientHeight: 500, scrollHeight: 540, datesHeight: DATES })
    ).toBe(true);
  });

  it("ignores a sub-pixel overflow", () => {
    expect(
      railDatesStayFolded(false, { clientHeight: 500, scrollHeight: 500.5, datesHeight: DATES })
    ).toBe(false);
  });

  it("stays folded on the measurement its own fold produced", () => {
    // 540 overflowed a 500px column; dropping the 96px stack leaves 444, which
    // now "fits" — putting the stack back would overflow again.
    expect(
      railDatesStayFolded(true, { clientHeight: 500, scrollHeight: 444, datesHeight: DATES })
    ).toBe(true);
  });

  it("stays folded when folding was not enough on its own", () => {
    expect(
      railDatesStayFolded(true, { clientHeight: 500, scrollHeight: 620, datesHeight: DATES })
    ).toBe(true);
  });

  it("unfolds once the window has room for the whole stack again", () => {
    // 444px of content in a 700px column: 256px spare, more than the stack.
    expect(
      railDatesStayFolded(true, { clientHeight: 700, scrollHeight: 444, datesHeight: DATES })
    ).toBe(false);
  });

  it("does not unfold on room that only just misses", () => {
    expect(
      railDatesStayFolded(true, { clientHeight: 540, scrollHeight: 444, datesHeight: DATES })
    ).toBe(true);
  });
})
