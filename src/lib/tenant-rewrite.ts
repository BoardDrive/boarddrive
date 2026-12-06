/**
 * Where the proxy rewrites `/{slug}/…` to: the same path without the slug,
 * and the SAME query string.
 *
 * `new URL(path, request.url)` keeps only the path, and a page's server-side
 * `searchParams` is read from the rewritten URL — so dropping the query there
 * blanked it for every slugged page: the token on `/{slug}/auth/link` (every
 * admin-sent sign-in link landed as "expired"), `error` and `callbackUrl` on
 * `/{slug}/login`, `?view=` on the minutes editor. Route handlers and
 * client-side reads never noticed, which is why it went unseen.
 */
export function tenantRewriteUrl(basePath: string, requestUrl: string | URL): URL {
  const source = new URL(requestUrl);
  const target = new URL(basePath, source);
  target.search = source.search;
  return target;
}
