/**
 * Strict YouTube URL allowlist for the minutes pipeline.
 *
 * The URL is forwarded to Supadata, which fetches it. Without a host check a
 * SUPERUSER could aim that fetch at an internal address. Only well-known
 * YouTube hosts are accepted; the original string is returned unchanged if it
 * parses so timestamp / playlist query params survive.
 */
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "www.youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

export function parseYoutubeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== "https:" && scheme !== "http:") return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;
  return trimmed;
}
