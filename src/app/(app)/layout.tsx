/**
 * Root layout for every route the proxy fronts. The document itself is in
 * src/app/root-document.tsx, shared with src/app/[tenant]/layout.tsx.
 */
import { RootDocument, rootMetadata, rootViewport } from "../root-document";

export const metadata = rootMetadata;
export const viewport = rootViewport;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <RootDocument>{children}</RootDocument>;
}
