/**
 * Whether a self-service "email me a sign-in link" request actually sends mail.
 *
 * Two problems lived on that path:
 *
 *  1. It was unthrottled. The proxy limiter only matches `/api/auth/signin/resend`,
 *     and the login page reaches Auth.js through a server action (a POST to
 *     `/{slug}/login`) that it never sees. Anyone could flood a member's inbox.
 *  2. It answered differently for members and non-members: a non-member was
 *     redirected to AccessDenied, a member to the check-email page. That is a
 *     roster oracle — a list of candidate addresses becomes a list of who sits on
 *     the board.
 *
 * The fix is to make every request look the same to the caller (Auth.js shows
 * the check-email page) and to decide privately whether mail goes out. Members
 * under the limit get a link; everyone else gets nothing and no signal. The
 * strict membership check is untouched where it matters: redeeming a link
 * (`GET /api/auth/callback/resend`) still refuses a non-member.
 *
 * The limiter is per-instance and in memory, like `login-rate-limit.ts`: it
 * bounds one host hammering one inbox, not a distributed attack. It counts every
 * request, member or not, so probing a list of addresses spends the same budget
 * as sending to one.
 */

const WINDOW_MS = 15 * 60_000;
/** Links per address per window: enough for a retry or two, not for a flood. */
export const MAX_PER_ADDRESS = 3;
/** Requests per IP per window, across all addresses. */
export const MAX_PER_IP = 10;

type Clock = () => number;

export interface MagicLinkThrottle {
  /** Records the request and answers whether it is within budget. */
  allow(ip: string, address: string): boolean;
}

export function createMagicLinkThrottle(now: Clock = Date.now): MagicLinkThrottle {
  const byAddress = new Map<string, number[]>();
  const byIp = new Map<string, number[]>();
  let lastSweep = 0;

  const recent = (m: Map<string, number[]>, key: string, t: number) =>
    (m.get(key) ?? []).filter((x) => t - x < WINDOW_MS);

  const sweep = (t: number) => {
    if (t - lastSweep < WINDOW_MS) return;
    lastSweep = t;
    for (const m of [byAddress, byIp]) {
      for (const [k, v] of m) {
        const kept = v.filter((x) => t - x < WINDOW_MS);
        if (kept.length === 0) m.delete(k);
        else m.set(k, kept);
      }
    }
  };

  return {
    allow(ip, address) {
      const t = now();
      sweep(t);
      const a = recent(byAddress, address, t);
      const i = recent(byIp, ip, t);
      // Count the attempt even when refusing: a caller who keeps knocking
      // should not get a fresh window by being told no.
      a.push(t);
      i.push(t);
      byAddress.set(address, a);
      byIp.set(ip, i);
      return a.length <= MAX_PER_ADDRESS && i.length <= MAX_PER_IP;
    },
  };
}

/** The throttle the app uses. */
export const magicLinkThrottle = createMagicLinkThrottle();

export type SendDecision = { send: true } | { send: false; reason: "throttled" | "not_member" };

/**
 * Throttle first, membership second: the throttle must see every request, and
 * a non-member's lookup should not be free for the caller either.
 */
export async function decideSignInLinkSend(opts: {
  ip: string;
  identifier: string;
  isMember: (address: string) => Promise<boolean>;
  throttle?: MagicLinkThrottle;
}): Promise<SendDecision> {
  const address = opts.identifier.trim().toLowerCase();
  const throttle = opts.throttle ?? magicLinkThrottle;
  if (!throttle.allow(opts.ip, address)) return { send: false, reason: "throttled" };
  if (!(await opts.isMember(address))) return { send: false, reason: "not_member" };
  return { send: true };
}
