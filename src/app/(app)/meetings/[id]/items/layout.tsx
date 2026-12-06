import type { ReactNode } from "react";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Pass-through. The quick-nav drawer used to live here so it survived
 * item↔item jumps; it now mounts one level up in `meetings/[id]/layout.tsx`
 * so the meeting editor shares the same tabs. This file stays so the
 * `items` segment keeps a layout slot if something else needs it later.
 */
export default function ItemsLayout({ children }: { children: ReactNode }) {
  return children;
}
