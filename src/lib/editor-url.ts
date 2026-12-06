/**
 * Which editor a browser path opens, read straight from the URL.
 *
 * The editor loaders use this at module load, before React has rendered
 * anything, to start their data request the moment their code arrives (see
 * the "early start" blocks in meeting-edit-loader.tsx and
 * item-edit-loader.tsx). No hook can answer that early.
 *
 * Slugged district paths only. The demo is left out on purpose: its requests
 * are answered by a fetch shim that may not be installed yet this early, and
 * an unslugged single-tenant path simply keeps the loader's normal start.
 */
import { DEMO_SLUG } from "@/lib/demo/constants";

export type EditorUrl =
  | { kind: "meeting"; prefix: string; meetingId: string }
  | { kind: "item"; prefix: string; meetingId: string; itemId: string };

const SEGMENT = "([^/]+)";
const MEETING_RE = new RegExp(`^/([a-z0-9][a-z0-9-]*)/meetings/${SEGMENT}/edit/?$`);
const ITEM_RE = new RegExp(`^/([a-z0-9][a-z0-9-]*)/meetings/${SEGMENT}/items/${SEGMENT}/?$`);

function decode(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

export function parseEditorUrl(pathname: string): EditorUrl | null {
  const meeting = MEETING_RE.exec(pathname);
  if (meeting) {
    const meetingId = decode(meeting[2]);
    if (meeting[1] === DEMO_SLUG || !meetingId) return null;
    return { kind: "meeting", prefix: `/${meeting[1]}`, meetingId };
  }
  const item = ITEM_RE.exec(pathname);
  if (item) {
    const meetingId = decode(item[2]);
    const itemId = decode(item[3]);
    if (item[1] === DEMO_SLUG || !meetingId || !itemId) return null;
    return { kind: "item", prefix: `/${item[1]}`, meetingId, itemId };
  }
  return null;
}
