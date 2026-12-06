"use client";

import Script from "next/script";
import { DOCACCESS_SCRIPT_SRC } from "@/lib/docaccess";

/**
 * Loads the DocAccess helper script. Render it only where `src/lib/docaccess.ts`
 * says DocAccess may run — the caller decides, this just injects.
 *
 * next/script rather than a hand-built <script> tag: it loads once per page
 * session however many times this mounts, which matters on client-side
 * navigation between agendas.
 */
export default function DocAccessScript() {
  return <Script id="docaccess-docbox" src={DOCACCESS_SCRIPT_SRC} strategy="afterInteractive" />;
}
