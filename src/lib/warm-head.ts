/**
 * `HEAD` handler for an API route that <ReturnWarmup /> warms.
 *
 * Next builds the app into several Vercel functions, and each one goes cold
 * on its own, so warming `/api/warm` alone left the routes a returning user
 * actually calls cold (see WARM_HEAD_PATHS in @/lib/return-warmup). A HEAD
 * request to the route itself boots whichever function serves it and loads
 * that route's modules, which is most of a cold start; this handler then
 * answers without touching auth, a database or the request.
 *
 * It must be exported explicitly (`export const HEAD = warmHead;`): without
 * one, Next answers HEAD by running the route's GET in full.
 *
 * Returns nothing and reads nothing, so it needs no auth: an anonymous caller
 * learns nothing and wakes no district database (the authenticated
 * `/api/warm` is the one that does that).
 */
export function warmHead(): Response {
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
