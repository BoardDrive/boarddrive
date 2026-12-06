import { describe, expect, it } from "vitest";
import {
  createMagicLinkThrottle,
  decideSignInLinkSend,
  MAX_PER_ADDRESS,
  MAX_PER_IP,
} from "./magic-link-send-policy";

const clock = () => {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => (t += ms) };
};

describe("createMagicLinkThrottle", () => {
  it("allows a few links to one address, then refuses", () => {
    const c = clock();
    const th = createMagicLinkThrottle(c.now);
    for (let i = 0; i < MAX_PER_ADDRESS; i++) expect(th.allow("1.1.1.1", "a@x.org")).toBe(true);
    expect(th.allow("1.1.1.1", "a@x.org")).toBe(false);
  });

  it("limits one IP across many addresses", () => {
    const th = createMagicLinkThrottle(clock().now);
    for (let i = 0; i < MAX_PER_IP; i++) expect(th.allow("2.2.2.2", `u${i}@x.org`)).toBe(true);
    expect(th.allow("2.2.2.2", "another@x.org")).toBe(false);
  });

  it("keeps different IPs and addresses apart", () => {
    const th = createMagicLinkThrottle(clock().now);
    for (let i = 0; i < MAX_PER_ADDRESS + 1; i++) th.allow("3.3.3.3", "a@x.org");
    expect(th.allow("4.4.4.4", "b@x.org")).toBe(true);
  });

  it("recovers after the window", () => {
    const c = clock();
    const th = createMagicLinkThrottle(c.now);
    for (let i = 0; i < MAX_PER_ADDRESS + 1; i++) th.allow("5.5.5.5", "a@x.org");
    expect(th.allow("5.5.5.5", "a@x.org")).toBe(false);
    c.advance(16 * 60_000);
    expect(th.allow("5.5.5.5", "a@x.org")).toBe(true);
  });

  it("does not hand a fresh window to a caller who keeps knocking", () => {
    const c = clock();
    const th = createMagicLinkThrottle(c.now);
    for (let i = 0; i < 20; i++) {
      th.allow("6.6.6.6", "a@x.org");
      c.advance(30_000); // 30s apart: still inside the window every time
    }
    expect(th.allow("6.6.6.6", "a@x.org")).toBe(false);
  });
});

describe("decideSignInLinkSend", () => {
  const member = async (a: string) => a === "member@x.org";

  it("sends to a member under the limit", async () => {
    const d = await decideSignInLinkSend({ ip: "7.7.7.7", identifier: "Member@X.org", isMember: member, throttle: createMagicLinkThrottle(clock().now) });
    expect(d).toEqual({ send: true });
  });

  it("stays silent for a non-member, without saying why to the caller", async () => {
    const d = await decideSignInLinkSend({ ip: "7.7.7.7", identifier: "stranger@x.org", isMember: member, throttle: createMagicLinkThrottle(clock().now) });
    expect(d).toEqual({ send: false, reason: "not_member" });
  });

  it("stops a flood to a member's inbox", async () => {
    const th = createMagicLinkThrottle(clock().now);
    const results = [];
    for (let i = 0; i < MAX_PER_ADDRESS + 2; i++) {
      results.push((await decideSignInLinkSend({ ip: "8.8.8.8", identifier: "member@x.org", isMember: member, throttle: th })).send);
    }
    expect(results).toEqual([true, true, true, false, false]);
  });

  it("does not look up membership once throttled", async () => {
    const th = createMagicLinkThrottle(clock().now);
    let lookups = 0;
    const counting = async () => (lookups++, true);
    for (let i = 0; i < MAX_PER_IP + 3; i++) {
      await decideSignInLinkSend({ ip: "9.9.9.9", identifier: `u${i}@x.org`, isMember: counting, throttle: th });
    }
    expect(lookups).toBe(MAX_PER_IP);
  });
});
