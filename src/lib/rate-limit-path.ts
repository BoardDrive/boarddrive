import { RESERVED_PATHS } from "./auth-tenant";

/**
 * Path handling and tier classification for the proxy's rate limiter.
 *
 * Kept out of proxy.ts so the decisions here — which is a slug, which tier a
 * route lands in — are unit-testable without constructing the auth stack.
 */

/* ------------------------------------------------------------------ */
/*  Tiers                                                             */
/*                                                                    */
/*  Buckets are keyed on IP, so on a NAT'd network (a district office */
/*  is one public IP for its whole staff) a tier is shared by         */
/*  everyone behind it. That is why the tiers that only ever front    */
/*  abuse are tight and the ones that carry ordinary app traffic are  */
/*  not: the numbers have to hold for a building, not a person.       */
/* ------------------------------------------------------------------ */

export const TIERS = {
  // Magic-link sign-in: one real email per request, to an address that must
  // already exist in the district. The tightest tier, and deliberately not
  // raised for shared IPs — a whole staff does not request sign-in links in
  // bursts, and this is the one endpoint an anonymous caller can turn into
  // someone else's inbox.
  email: { window: 300_000, max: 10 },
  // Other sign-in/sign-out actions (Google, session teardown). No email, no
  // provider cost — the only reason to bound it is request volume, and a
  // district signing in at 8am on Monday is one IP doing exactly this.
  auth: { window: 300_000, max: 30 },
  // PDF/packet generation: reads the full meeting graph and renders a
  // document per call, and the agenda PDF is reachable with no session at
  // all. Kept well below the default tier.
  pdf: { window: 60_000, max: 20 },
  ai: { window: 60_000, max: 30 },      // AI generation
  // Inbound email webhooks. Keyed on the mail provider's IPs, not a district's,
  // so this bounds the fleet's deliveries rather than one office's. Loose
  // enough to absorb the burst a provider replays after our endpoint has been
  // down, tight enough that a flood cannot run up an AI bill — and each
  // district's own daily cap (`consumeAiQuota`) is still underneath it.
  inbound: { window: 60_000, max: 60 },
  cron: { window: 60_000, max: 3 },     // Cron endpoints
  admin: { window: 60_000, max: 150 },  // Admin routes
  // Inbound provider callbacks (Stripe). Every district's billing events
  // arrive from one provider's IPs, so they all share a bucket — the default
  // tier is a ceiling on the whole fleet's payment traffic at once. A 429 here
  // is not a dropped request the user can retry: it is a plan that silently
  // fails to activate until the provider's own retry catches up. Signature
  // verification, not this limit, is what makes the route safe.
  webhook: { window: 60_000, max: 600 },
  default: { window: 60_000, max: 300 },// Everything else
} as const;

export type RateLimitTier = keyof typeof TIERS;

/**
 * Routes that spend money at an AI provider on every call.
 *
 * `/summary-pdf` used to be here. It renders a PDF from `aiSummary` values
 * already stored in the database and makes no provider call, so it belongs in
 * the pdf tier — where the cost it actually imposes (rendering) is bounded.
 */
const AI_SUFFIXES = [
  "/generate-minutes",
  "/regenerate-summaries",
  "/generate-consent-action",
  "/generate-description",
  "/generate-summary",
  "/review-writing",
  "/podcast-script",
  "/podcast-audio",
  "/feedback",
  "/date-check",
  "/summarize",
  // Each help question is a provider call.
  "/help/ask",
  // A Library question is three paid calls — embed, rerank, then the answer —
  // and is open to every authenticated member.
  "/policies/ask",
  // "Ask this document": each question is a page check and an answer. Its
  // status check is `/ask/status`, deliberately not on this tier.
  "/ask",
  // Reindexing re-embeds a whole manual. SUPERUSER-only, so abuse is unlikely,
  // but a double-click shouldn't buy two full passes over a 400-page PDF.
  "/reindex",
];

/**
 * Document generators. `/packet` matches the packet itself but not
 * `/packet/options`, which is a cheap JSON read and stays on the default tier.
 */
const PDF_SUFFIXES = [
  "/agenda-pdf",
  "/summary-pdf",
  "/motion-pdf",
  "/feedback-pdf",
  "/ai-minutes-pdf",
  "/transcript-pdf",
  "/packet",
];

/** Which tier `pathname` (already slug-stripped) belongs to. */
export function rateLimitTier(pathname: string): RateLimitTier {
  // Magic link first — it is a more specific case of the signin prefix below.
  if (pathname === "/api/auth/signin/resend") return "email";
  // Only actual auth actions (signin/signout), not session reads.
  if (
    pathname === "/api/auth/signin" ||
    pathname === "/api/auth/signout" ||
    pathname.startsWith("/api/auth/signin/") ||
    pathname.startsWith("/api/auth/signout/")
  ) {
    return "auth";
  }
  if (pathname.startsWith("/api/webhooks/")) return "webhook";
  if (pathname.startsWith("/api/cron/")) return "cron";
  if (pathname.startsWith("/api/inbound/")) return "inbound";
  if (pathname.startsWith("/api/admin/")) return "admin";
  for (const suffix of AI_SUFFIXES) {
    if (pathname.endsWith(suffix)) return "ai";
  }
  for (const suffix of PDF_SUFFIXES) {
    if (pathname.endsWith(suffix)) return "pdf";
  }
  return "default";
}

/**
 * The path the limiter should classify, with any tenant slug prefix removed.
 *
 * Every API call the app makes is slug-prefixed — `createApi()` builds
 * `/{slug}/api/...` (src/lib/api-client.ts) — and the proxy rewrites that down
 * to `/api/...` only after routing. Classifying the raw pathname therefore saw
 * `/lhs/api/help/ask`, which does not start with `/api/`, so the limiter
 * returned null for it: in practice every tenant-scoped request, authenticated
 * or not, went unlimited. Strip a leading non-reserved segment so the tiers
 * apply to the route that actually runs.
 *
 * Purely lexical — no tenant lookup, so it stays cheap enough to run in front
 * of every request. A first segment that names a real top-level route (`api`,
 * `meetings`, `admin`, `auth`, …) is in RESERVED_PATHS and is left alone;
 * anything else can only be a slug, and a slug naming no tenant is redirected
 * to /not-found by handleTenantRouting regardless.
 */
export function rateLimitPath(pathname: string): string {
  const match = pathname.match(/^\/([a-z0-9][a-z0-9-]*)(\/.*)$/);
  const first = match?.[1];
  if (!first || RESERVED_PATHS.has(first)) return pathname;
  const secretLogin = process.env.PLATFORM_LOGIN_PATH?.trim()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (secretLogin && first === secretLogin) return pathname;
  return match[2];
}
