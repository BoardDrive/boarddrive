/**
 * What the page-analytics scripts are allowed to report.
 *
 * Vercel Analytics and Speed Insights send the page's URL to a third party. Most
 * URLs here are harmless, but two kinds are not:
 *
 *  - `/auth/link?token=…&email=…` is the interstitial an emailed sign-in link
 *    lands on. The token is single-use and still VALID while that page is open,
 *    so reporting the URL hands a live credential and a member's address to the
 *    analytics provider. Same for the OAuth consent and callback pages.
 *  - Any URL could carry a credential in its query string.
 *
 * So: sign-in and OAuth pages are not reported at all (there is nothing to learn
 * from them that is worth the exposure), and a short list of credential-bearing
 * parameter names is stripped everywhere else. Routes are slug-prefixed
 * (`/{slug}/auth/link`), so the path test looks for the segment anywhere.
 */

const SENSITIVE_PARAMS = [
  "token",
  "email",
  "code",
  "state",
  "access_token",
  "id_token",
  "refresh_token",
  "session_state",
  "client_secret",
  "code_challenge",
];

const AUTH_PATH = /(?:^|\/)(?:auth|oauth)(?:\/|$)|\/api\/auth(?:\/|$)/;

/** The URL to report, or null to report nothing for this page. */
export function sanitizeAnalyticsUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url, "http://localhost");
  } catch {
    return null;
  }
  if (AUTH_PATH.test(parsed.pathname)) return null;
  let changed = false;
  for (const name of SENSITIVE_PARAMS) {
    if (parsed.searchParams.has(name)) {
      parsed.searchParams.delete(name);
      changed = true;
    }
  }
  if (!changed) return url;
  // Keep the shape the caller gave us: absolute stays absolute, relative stays relative.
  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(url);
  return absolute ? parsed.toString() : `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/** `beforeSend` for both scripts: drop the event or clean its URL. */
export function analyticsBeforeSend<T extends { url: string }>(event: T): T | null {
  const url = sanitizeAnalyticsUrl(event.url);
  return url === null ? null : { ...event, url };
}
