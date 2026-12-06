import { loadSettingsSnapshot } from "@/lib/settings-bootstrap";
import MeetingToolsClient from "./meeting-tools-client";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

// Per-request by definition — see the meeting settings page.

// Server-seeded so the toggles paint with their real state on the first frame
// rather than after a mount-time GET /api/settings; null falls back to the fetch.
export default async function MeetingToolsPage() {
  return <MeetingToolsClient initialSettings={await loadSettingsSnapshot()} />;
}
