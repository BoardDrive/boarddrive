/**
 * The district's Video Recording Link (Settings › Meeting Information), shaped
 * for the public archive.
 *
 * The setting is one district-wide URL — a YouTube channel, a Vimeo page, a
 * Drive folder — not a per-meeting video, so the archive presents it as "where
 * meeting videos live" rather than attaching it to any one meeting.
 *
 * It is rendered as an href on a page anonymous visitors read, so only http(s)
 * passes: the settings validator only checks that the value parses as a URL,
 * which `javascript:` does.
 */

export interface PublicVideoLink {
  href: string;
  /** Where the videos are, for the link text — null when the host is not one we name. */
  service: "YouTube" | "Vimeo" | "Google Drive" | null;
}

const SERVICES: { service: NonNullable<PublicVideoLink["service"]>; hosts: string[] }[] = [
  { service: "YouTube", hosts: ["youtube.com", "youtu.be", "youtube-nocookie.com"] },
  { service: "Vimeo", hosts: ["vimeo.com"] },
  { service: "Google Drive", hosts: ["drive.google.com"] },
];

export function publicVideoLink(raw: string | null | undefined): PublicVideoLink | null {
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

  const host = url.hostname.toLowerCase();
  const match = SERVICES.find(({ hosts }) =>
    hosts.some((h) => host === h || host.endsWith(`.${h}`))
  );
  return { href: url.toString(), service: match?.service ?? null };
}
