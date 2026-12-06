import { loadSettingsSnapshot } from "@/lib/settings-bootstrap";
import MeetingSettingsClient from "./meeting-settings-client";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

// Reading a district's own settings is per-request by definition, so say so
// rather than leaving it to a static-render probe bailing out on headers().

// Settings is the one admin page reached straight from the sidebar, and it used
// to pay for that in three serial waits: the route chunk, then a mount, then
// GET /api/settings. Reading the snapshot here folds the third into the first —
// the RSC payload arrives with the district's settings already in it, and the
// client component renders them on its first paint instead of "Loading settings…".
//
// loadSettingsSnapshot() returns null rather than throwing, so a role that may
// not read settings (or a failed read) still gets the page it got before: the
// client falls back to the fetch and keeps its own access check.
export default async function MeetingSetupPage() {
  // withBrandLogo: the branding card renders it. It still arrives only when the
  // shell has not already supplied it through useRole() — see loadSettingsSnapshot.
  return <MeetingSettingsClient initialSettings={await loadSettingsSnapshot({ withBrandLogo: true })} />;
}
