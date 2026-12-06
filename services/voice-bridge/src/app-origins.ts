/**
 * Which app deployments this bridge will talk to.
 *
 * One bridge can serve more than one deployment (each with its own control
 * database and so its own calls). The deployment that placed a call names
 * itself in the Media Stream's `app` parameter, and the bridge fetches that
 * call's session from it. The bridge sends the shared secret to whatever
 * origin it picks, so the parameter is only ever a hint: an origin that is not
 * on the allowlist is ignored and the default `APP_URL` is used instead.
 */

/** "https://Example.com:443/x" → "https://example.com", or null if it is not an http(s) URL. */
export function toOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** The default app plus any extra origins from a comma-separated list. */
export function parseAllowedOrigins(appUrl: string, extra: string | undefined): ReadonlySet<string> {
  const origins = new Set<string>();
  for (const value of [appUrl, ...(extra ?? "").split(",")]) {
    const origin = toOrigin(value);
    if (origin) origins.add(origin);
  }
  return origins;
}

/**
 * The app a call should use: the one it named if that is allowed, otherwise
 * the default. `rejected` carries the host of an origin that was named but is
 * not allowed, for the log.
 */
export function chooseAppUrl(
  requested: string | undefined,
  allowed: ReadonlySet<string>,
  defaultUrl: string
): { appUrl: string; rejected: string | null } {
  if (!requested) return { appUrl: defaultUrl, rejected: null };
  const origin = toOrigin(requested);
  if (origin && allowed.has(origin)) return { appUrl: origin, rejected: null };
  return { appUrl: defaultUrl, rejected: origin ? new URL(origin).host : "(invalid)" };
}
