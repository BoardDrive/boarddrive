/**
 * Sign out, returning to the *district's* login page.
 *
 * Moved here from nav-bar.tsx so every sign-out entry point behaves
 * identically — duplicating it would have meant duplicating the CSRF dance and
 * the prefix rule below.
 *
 * A slugged /{slug}/login matters because that page is what tells the server
 * which tenant to authenticate against — it's what sets the bd-login-tenant
 * cookie that carries the district through the OAuth / magic-link round trip.
 * Signing out to an unslugged /login used to strand district users on a page
 * they couldn't sign in from. `prefix` is "" only when there is no tenant
 * (platform admin), where /login correctly forwards to the base URL.
 */
export async function signOutToLogin(prefix = ""): Promise<void> {
  const { clearAttachmentServiceWorkerCache } = await import("./attachment-prefetch");
  await clearAttachmentServiceWorkerCache();
  const callbackUrl = encodeURIComponent(`${prefix}/login`);
  // Auth.js actions are only registered at /api/auth/* — tenant slug prefixes
  // (e.g. /dev/api/auth/signout) are rewritten by the proxy but Auth.js still
  // parses the original pathname and returns UnknownAction (400).
  const signOutUrl = `/api/auth/signout?callbackUrl=${callbackUrl}`;
  try {
    const res = await fetch("/api/auth/csrf");
    const { csrfToken } = await res.json();
    const form = document.createElement("form");
    form.method = "POST";
    form.action = signOutUrl;
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = "csrfToken";
    input.value = csrfToken;
    form.appendChild(input);
    document.body.appendChild(form);
    form.submit();
  } catch {
    // CSRF fetch failed — fall back to the GET confirmation page rather than
    // leaving the user signed in with a dead button.
    window.location.href = signOutUrl;
  }
}
