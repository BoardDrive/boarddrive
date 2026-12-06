/**
 * Recent uploads from a district's YouTube channel, for the AI Minute Maker.
 *
 * Reads YouTube's public channel feed (`/feeds/videos.xml`) — free, no API
 * key, no quota. The feed says nothing about captions, and that is fine: the
 * Minute Maker shows these only as links to open on YouTube, never as values
 * it fills in. The secretary has to look at the page to confirm it is the
 * right meeting and that CC is available, then paste the URL themselves.
 *
 * The feed is keyed on a channel id (`UC…`), but districts paste their
 * `@handle` link into Settings. A handle is resolved by fetching the channel
 * page once and reading the feed link YouTube puts in its <head>; the answer
 * is cached per instance, since a handle's channel never changes.
 *
 * Every fetch goes to www.youtube.com with a path built here from validated
 * parts — the setting's host is checked, never forwarded — so the setting
 * cannot aim a server fetch anywhere else.
 *
 * Failure is quiet by design. The feed is known to 404 intermittently, and
 * the list is a convenience beside the existing "Open your district's
 * recordings" link: anything that goes wrong returns no videos, not an error.
 */

export interface RecentVideo {
  id: string;
  title: string;
  url: string;
  /** ISO timestamp from the feed's <published>. */
  published: string;
}

/** Where a channel's feed lives, from the district's recordings link. */
export type ChannelRef =
  | { kind: "channel"; channelId: string }
  | { kind: "user"; user: string }
  | { kind: "page"; path: string };

const CHANNEL_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com"]);
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Parse a recordings link into a channel reference, or null when it is not a
 * YouTube channel link (a Vimeo page, a Drive folder, a single video).
 */
export function parseChannelLink(raw: string | null | undefined): ChannelRef | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  if (!CHANNEL_HOSTS.has(url.hostname.toLowerCase())) return null;

  const [first, second] = url.pathname.split("/").filter(Boolean);
  if (!first) return null;
  let head: string;
  try {
    head = decodeURIComponent(first);
  } catch {
    return null;
  }
  if (head.startsWith("@")) {
    const handle = head.slice(1);
    return NAME.test(handle) ? { kind: "page", path: `/@${handle}` } : null;
  }
  if (!second) return null;
  if (head === "channel") return CHANNEL_ID.test(second) ? { kind: "channel", channelId: second } : null;
  if (head === "user") return NAME.test(second) ? { kind: "user", user: second } : null;
  if (head === "c") return NAME.test(second) ? { kind: "page", path: `/c/${second}` } : null;
  return null;
}

/** The channel id named in a channel page's HTML, or null. */
export function channelIdFromPage(html: string): string | null {
  const patterns = [
    /feeds\/videos\.xml\?channel_id=(UC[A-Za-z0-9_-]{22})/,
    /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})"/,
    /"externalId":"(UC[A-Za-z0-9_-]{22})"/,
  ];
  for (const re of patterns) {
    const match = html.match(re);
    if (match) return match[1];
  }
  return null;
}

function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Parse the channel feed, newest first. Shorts are left out — a board meeting
 * is never one, and a district that posts them would otherwise crowd the
 * meetings off a three-item list.
 */
export function parseChannelFeed(xml: string): RecentVideo[] {
  const videos: RecentVideo[] = [];
  for (const [, entry] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const id = entry.match(/<yt:videoId>([A-Za-z0-9_-]{11})<\/yt:videoId>/)?.[1];
    if (!id) continue;
    const link = entry.match(/<link rel="alternate" href="([^"]+)"/)?.[1] ?? "";
    if (link.includes("/shorts/")) continue;
    const title = decodeXml(entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "").trim();
    const published = entry.match(/<published>([^<]+)<\/published>/)?.[1] ?? "";
    videos.push({
      id,
      title: title || "Untitled video",
      // Built from the id rather than taken from the feed, so the link the
      // secretary is sent to is always a plain youtube.com watch page.
      url: `https://www.youtube.com/watch?v=${id}`,
      published,
    });
  }
  return videos.sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
}

const FETCH_TIMEOUT_MS = 5_000;
const FEED_TTL_MS = 10 * 60_000;
const channelIdCache = new Map<string, string>();
const feedCache = new Map<string, { at: number; videos: RecentVideo[] }>();

async function fetchText(path: string): Promise<string | null> {
  try {
    const res = await fetch(`https://www.youtube.com${path}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "Accept-Language": "en-US,en;q=0.9" },
      cache: "no-store",
    });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

async function feedPath(ref: ChannelRef): Promise<string | null> {
  if (ref.kind === "channel") return `/feeds/videos.xml?channel_id=${ref.channelId}`;
  if (ref.kind === "user") return `/feeds/videos.xml?user=${encodeURIComponent(ref.user)}`;
  let channelId = channelIdCache.get(ref.path);
  if (!channelId) {
    const html = await fetchText(ref.path);
    channelId = html ? channelIdFromPage(html) ?? undefined : undefined;
    if (!channelId) {
      console.warn(`[youtube-feed] could not resolve a channel id for ${ref.path}`);
      return null;
    }
    channelIdCache.set(ref.path, channelId);
  }
  return `/feeds/videos.xml?channel_id=${channelId}`;
}

/** The channel's most recent uploads, or [] when they cannot be read. */
export async function fetchRecentVideos(ref: ChannelRef, limit = 3): Promise<RecentVideo[]> {
  const path = await feedPath(ref);
  if (!path) return [];
  const cached = feedCache.get(path);
  if (cached && Date.now() - cached.at < FEED_TTL_MS) return cached.videos.slice(0, limit);
  const xml = await fetchText(path);
  if (!xml) {
    console.warn(`[youtube-feed] feed unavailable: ${path}`);
    return [];
  }
  const videos = parseChannelFeed(xml);
  feedCache.set(path, { at: Date.now(), videos });
  return videos.slice(0, limit);
}
