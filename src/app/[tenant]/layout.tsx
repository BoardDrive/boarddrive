/**
 * Root layout for district pages served WITHOUT the proxy.
 *
 * `/{slug}/dashboard` is excluded from the proxy matcher (src/proxy.ts), so the
 * CDN can answer it with the prerendered shell — the document and the boot
 * loader — without a function running first. Nothing here reads the request
 * before the Suspense boundary inside RootDocument; the district reaches the
 * code below it through `next/root-params` (getTenantContext() in
 * src/lib/tenant.ts), which is why this segment has to be a ROOT layout.
 *
 * What the proxy did for these paths, each page does itself with
 * guardTenantPage() (src/lib/tenant-page-guard.ts).
 */
import "@/lib/tenant-root-param";
import { RootDocument, rootMetadata, rootViewport } from "../root-document";

export const metadata = rootMetadata;
export const viewport = rootViewport;

export default function TenantRootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <RootDocument>{children}</RootDocument>;
}

/**
 * Next requires at least one value for a root parameter at build time. This one
 * is deliberately not a possible slug (SLUG_RE), so no district is prerendered
 * and the page guard 404s it. Every real district is served from the fallback
 * shell — the same document and boot loader, since nothing above the Suspense
 * boundary reads the parameter — and resolved at request time.
 */
export function generateStaticParams() {
  return [{ tenant: "-" }];
}
