import type { NameSpan } from "./names";

/**
 * Client for the spaCy name detector in `services/pii-ner/` (deployed on
 * Railway). It returns WHERE the person names are; the caller unions these
 * with `compromise`'s candidates and applies its own filtering.
 *
 * Being retired: the in-process BERT detector (./bert-names.ts) replaces it.
 * Until PII_NER_URL/PII_NER_TOKEN are unset it still runs alongside, so the
 * cutover is an env change, not a deploy; delete this and the service after.
 *
 * Unlike the rest of this directory, this makes a network call, and the text
 * it sends is unredacted — that is the point of it. What keeps that bounded:
 *
 *  - The service is ours: it holds nothing, writes nothing, and logs nothing
 *    about a request. It is a hosting relationship, not a vendor that
 *    processes the content for its own purposes.
 *  - The URL must be https (or loopback, for local development), so the text
 *    is never sent in the clear.
 *  - Every request carries PII_NER_TOKEN; the service refuses without it.
 *
 * FAILS OPEN TO `compromise`, NOT TO UNREDACTED TEXT. Unconfigured, down, slow
 * or malformed → this returns [] and redaction proceeds on the in-process pass
 * alone, exactly as it did before the service existed. Failing closed here
 * would turn a Railway blip into blocked uploads for every district. The
 * failure is logged (never the text) so a service that is silently down shows
 * up in the Vercel logs.
 */

/**
 * The upload dialog waits on short text (a filename, the head of a document),
 * so the base budget is tight. Whole documents are redacted in background
 * workflows, where spaCy needs roughly a second per 7,000 words — giving them
 * the same 2.5s would quietly drop long documents to the in-process pass.
 */
const REMOTE_TIMEOUT_BASE_MS = 2_500;
const REMOTE_TIMEOUT_PER_1K_CHARS_MS = 200;
const REMOTE_TIMEOUT_MAX_MS = 20_000;

function timeoutFor(text: string): number {
  const scaled = REMOTE_TIMEOUT_BASE_MS + (text.length / 1000) * REMOTE_TIMEOUT_PER_1K_CHARS_MS;
  return Math.min(REMOTE_TIMEOUT_MAX_MS, Math.round(scaled));
}

/** Matches MAX_BODY_BYTES in services/pii-ner/app.py. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function remoteConfig(): { url: string; token: string } | null {
  const base = process.env.PII_NER_URL?.trim();
  const token = process.env.PII_NER_TOKEN?.trim();
  if (!base || !token) return null;

  let url: URL;
  try {
    url = new URL("/v1/people", base);
  } catch {
    console.error("[privacy/remote-names] PII_NER_URL is not a valid URL; skipping remote pass");
    return null;
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !loopback) {
    console.error("[privacy/remote-names] PII_NER_URL must be https; skipping remote pass");
    return null;
  }
  return { url: url.toString(), token };
}

function isSpan(value: unknown, textLength: number): value is NameSpan {
  if (typeof value !== "object" || value === null) return false;
  const { start, end } = value as Record<string, unknown>;
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    (start as number) >= 0 &&
    (start as number) < (end as number) &&
    (end as number) <= textLength
  );
}

export async function fetchRemotePeople(text: string): Promise<NameSpan[]> {
  const config = remoteConfig();
  if (!config || !text.trim()) return [];

  const body = JSON.stringify({ text });
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
    console.warn("[privacy/remote-names] text exceeds service limit; using in-process pass only");
    return [];
  }

  const startedAt = Date.now();
  try {
    const res = await fetch(config.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(timeoutFor(text)),
      cache: "no-store",
    });
    if (!res.ok) {
      console.warn(`[privacy/remote-names] service returned ${res.status}; using in-process pass only`);
      return [];
    }
    const json = (await res.json()) as { people?: unknown };
    if (!Array.isArray(json.people)) {
      console.warn("[privacy/remote-names] malformed response; using in-process pass only");
      return [];
    }
    return json.people.filter((p): p is NameSpan => isSpan(p, text.length));
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown";
    console.warn(
      `[privacy/remote-names] request failed (${reason}) after ${Date.now() - startedAt}ms; using in-process pass only`
    );
    return [];
  }
}
