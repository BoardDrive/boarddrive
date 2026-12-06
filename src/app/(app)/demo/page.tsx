import { redirect } from "next/navigation";

import { DEMO_MEETING_ID } from "@/lib/demo/constants";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * /demo drops a visitor straight into the seeded agenda — there is no
 * dashboard behind it. A server redirect avoids a blank main area while client
 * JS loads; the demo store still re-seeds on first API read when localStorage
 * is empty or stale (see src/lib/demo/store.ts). Use **Start over** on the
 * demo banner when the working copy no longer has this meeting.
 */
export default function DemoIndexPage() {
  redirect(`/demo/meetings/${DEMO_MEETING_ID}/edit`);
}
