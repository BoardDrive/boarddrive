/**
 * URL handling for link attachments.
 *
 * The server never fetches a user-supplied attachment URL — it only stores it
 * and, on the file route, redirects the browser to it. So the job here is
 * narrow: confirm the string is a URL the browser can follow, and refuse the
 * schemes that turn a redirect into code execution (`javascript:`) or an
 * inline payload (`data:`).
 */

/**
 * Turn what a person typed into a link into something `new URL` accepts.
 *
 * People type `www.example.com` or `example.com/agenda` and expect it to work;
 * without a scheme a browser reads that as a path on our own site. So anything
 * that doesn't start with a scheme gets `https://`. A scheme means `word://`
 * or one of the schemes that carry no slashes (`mailto:`, `javascript:` …) —
 * those are left alone so `parseHttpUrl` still refuses them. `host:port` is
 * NOT a scheme, which is why this doesn't just test for a colon.
 */
export function normalizeLinkInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  if (/^(mailto|tel|sms|javascript|data|file|blob|about|vbscript):/i.test(trimmed)) return trimmed;
  return `https://${trimmed.replace(/^\/\//, "")}`;
}

/**
 * Parse `raw` and return it only if it is a well-formed http(s) URL.
 * Returns null for anything else — malformed strings, `javascript:`, `data:`,
 * `file:`, and every other scheme.
 */
export function parseHttpUrl(raw: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") return null;
  return parsed;
}
