/**
 * Which URL is the user's *current* Google profile photo?
 *
 * Read it off the raw OIDC `profile`, never off `user`. Auth.js hands the
 * signIn callback `userByAccount ?? userFromProvider` (@auth/core
 * lib/actions/callback), so once the Google account is linked — that is, on
 * every sign-in after the first — `user` IS the stored database row and
 * `user.image` is the stale column we are trying to refresh. Using it would
 * make the refresh a no-op forever. `profile` is the live ID-token payload on
 * both paths.
 *
 * `user.image` is kept only as a fallback for a token that somehow arrives
 * without a `picture` claim, and anything that is not an https URL is dropped
 * rather than written into an `<img src>`.
 */
export function googleAvatarUrl(
  profile: { picture?: unknown } | null | undefined,
  user: { image?: string | null } | null | undefined
): string | null {
  const picture = profile?.picture;
  if (typeof picture === "string" && picture.startsWith("https://")) return picture;
  const stored = user?.image;
  return typeof stored === "string" && stored.startsWith("https://") ? stored : null;
}
