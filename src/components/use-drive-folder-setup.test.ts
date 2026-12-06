import { describe, expect, it } from "vitest";
import { shareSettleDelay } from "./use-drive-folder-setup";

/**
 * When "we can't see that folder" is worth waiting out, and when it is the
 * honest answer.
 *
 * The setup run grants access and then immediately asks the server whether the
 * folder is reachable. On a district whose Workspace refuses service-account
 * addresses, that grant goes to a Google Group, and a Drive ACL granted to a
 * group has to resolve through membership — which on a group created minutes
 * earlier can lag. The failure is byte-identical to a folder nobody shared:
 * Drive 404s, and PUT /api/settings answers needs-share.
 *
 * So the grant is the whole discriminator, and these cases exist to keep it
 * that way. Retrying without one would make every district that genuinely has
 * not shared anything sit through the delays before being told what to do —
 * a worse flow than the race this fixes.
 */
describe("shareSettleDelay", () => {
  it("waits when we just granted access and the folder is not visible yet", () => {
    expect(shareSettleDelay(0, true, "needs-share")).toBeGreaterThan(0);
    expect(shareSettleDelay(1, true, "needs-share")).toBeGreaterThan(0);
  });

  it("does NOT wait when no grant stands behind the failure", () => {
    // The share step was skipped or failed — a magic-link admin with no Google
    // token, or a Workspace that blocked it. needs-share is then the truth,
    // and the address belongs on screen immediately.
    expect(shareSettleDelay(0, false, "needs-share")).toBeNull();
  });

  it("does NOT wait for failures that are not needs-share", () => {
    // A claimed drive, a My Drive folder, an unconfigured deployment: none of
    // these become true by waiting.
    expect(shareSettleDelay(0, true, "claimed")).toBeNull();
    expect(shareSettleDelay(0, true, "my-drive")).toBeNull();
    expect(shareSettleDelay(0, true, "drive-not-configured")).toBeNull();
    expect(shareSettleDelay(0, true, undefined)).toBeNull();
    expect(shareSettleDelay(0, true, null)).toBeNull();
  });

  it("gives up after a bounded number of attempts", () => {
    expect(shareSettleDelay(3, true, "needs-share")).toBeNull();
    expect(shareSettleDelay(99, true, "needs-share")).toBeNull();
  });

  it("keeps the total wait short enough to sit inside a saving step", () => {
    let total = 0;
    for (let attempt = 0; ; attempt++) {
      const delay = shareSettleDelay(attempt, true, "needs-share");
      if (delay === null) break;
      total += delay;
    }
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(30_000);
  });
});
