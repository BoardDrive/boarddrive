/**
 * Where to send a district that has just been told to upgrade.
 *
 * A relative path, not an absolute URL: this is for the browser to navigate
 * to on the origin it is already on, so it needs none of the `AUTH_URL`
 * reasoning that Stripe's return URLs do. The slug prefix is included because
 * the proxy rewrites `/{slug}/…` → `/…`, so a multi-tenant deployment lands
 * nowhere without it. A deployment that ships billing but has no Stripe key
 * still gets the link: the page tells them who to contact, which is the right
 * next step.
 *
 * Deliberately NOT in ./guard.ts, and deliberately importing nothing from
 * `@/ee`. The dashboard calls this, and importing anything from the `@/ee`
 * barrel loads every module it re-exports: on 2026-11-03 that was what made a
 * cold dashboard request also load text-to-speech, the spreadsheet and Word
 * readers, the DOCX writer and the name detector's NLP lexicon, none of which
 * it uses. The only thing this needed from the barrel was `BILLING_AVAILABLE`,
 * a constant `true` since the OSS build was retired (see CLAUDE.md, Billing).
 * If an OSS build ever returns, this must answer null there again, and that
 * answer has to come from somewhere other than the server barrel.
 */
export async function upgradePath(): Promise<string | null> {
  const { getTenantSlug } = await import("@/lib/tenant");
  const slug = await getTenantSlug();
  return `${slug ? `/${slug}` : ""}/admin/settings/billing`;
}
