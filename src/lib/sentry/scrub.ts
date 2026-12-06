/**
 * What an error report may carry to Sentry.
 *
 * Sentry is an outside processor, and district content must not reach it: a
 * request body is an agenda item as typed, a query string can carry a search,
 * a header carries the session cookie, and a failed query's message carries
 * every bound value (see src/lib/log-safe.ts). `sendDefaultPii: false` keeps
 * the SDK from adding the obvious fields; this is the second layer, and it
 * runs on every event and breadcrumb in both runtimes (server, browser).
 *
 * Kept: stack traces, route names, status codes, ids, the district slug (as a
 * tag — district names are public). Dropped: request bodies, cookies, headers,
 * query strings, user identity, UI click breadcrumbs (their CSS selectors can
 * quote a title attribute). Rewritten: email addresses, phone numbers and
 * a Drizzle query's `params:` tail inside any message.
 *
 * Pure and dependency-free so it can be tested and imported from the browser.
 */
import type { Breadcrumb, ErrorEvent } from "@sentry/nextjs";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// North American phone shapes only. Narrower than log-safe's scrubNumbers on
// purpose: that one also eats dates and UUID segments, which are what make a
// report diagnosable.
const PHONE = /(?<![\w-])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?![\w-])/g;

/** Masks values a free-text message can quote. */
export function scrubText(text: string): string {
  // Drizzle: "Failed query: <sql>\nparams: <values>" — the SQL is diagnostic,
  // the params are the data.
  const paramsAt = text.search(/\nparams:/);
  const head = paramsAt >= 0 ? `${text.slice(0, paramsAt)}\nparams: [withheld]` : text;
  // Postgres detail lines quote the offending value: Key (email)=(a@b.org).
  return head
    .replace(/(Key \([^)]*\))=\([^)]*\)/g, "$1=([withheld])")
    .replace(EMAIL, "[email]")
    .replace(PHONE, "[number]");
}

/** Path only: a query string can carry a search or a token. */
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut >= 0 ? url.slice(0, cut) : url;
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === name && typeof value === "string") return value;
  }
  return undefined;
}

// "(node:7) ExperimentalWarning: …", "(node:7) [DEP0040] DeprecationWarning: …"
const NODE_PROCESS_WARNING = /^\(node:\d+\) (?:\[[A-Z0-9]+\] )?\w*Warning: /;

/**
 * Node prints its own process warnings through console.error, so
 * captureConsole would file every cold start's ExperimentalWarning as an
 * error. They are runtime notices, not failures in this app.
 */
export function isNodeProcessWarning(event: ErrorEvent): boolean {
  const texts = [event.message, event.logentry?.message, ...(event.exception?.values ?? []).map((v) => v.value)];
  return texts.some((t) => typeof t === "string" && NODE_PROCESS_WARNING.test(t));
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    // The proxy stamps the district on the request; keep it as a tag before
    // the headers go, so issues can be filtered by district.
    const slug = headerValue(event.request.headers, "x-tenant-slug");
    if (slug && /^[a-z0-9-]{1,63}$/.test(slug)) {
      event.tags = { ...event.tags, district: slug };
    }
    event.request = {
      method: event.request.method,
      url: event.request.url ? stripQuery(event.request.url) : undefined,
    };
  }
  delete event.user;
  delete event.server_name;

  if (event.message) event.message = scrubText(event.message);
  if (event.logentry?.message) {
    event.logentry = { message: scrubText(event.logentry.message) };
  }
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubText(ex.value);
  }
  // captureConsole puts the raw console arguments here.
  if (event.extra && "arguments" in event.extra) {
    const { arguments: _args, ...rest } = event.extra;
    event.extra = rest;
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb).filter((b): b is Breadcrumb => b !== null);
  }
  return event;
}

export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  // ui.click / ui.input selectors can quote element attributes (a title, an
  // aria-label) that hold agenda text.
  if (crumb.category?.startsWith("ui.")) return null;
  const out: Breadcrumb = { ...crumb };
  if (out.message) out.message = scrubText(out.message);
  if (out.data) {
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(out.data)) {
      if (key === "arguments") continue; // console breadcrumbs: raw args
      if ((key === "url" || key === "from" || key === "to") && typeof value === "string") {
        data[key] = stripQuery(value);
      } else if (typeof value === "string") {
        data[key] = scrubText(value);
      } else if (typeof value === "number" || typeof value === "boolean") {
        data[key] = value;
      }
    }
    out.data = data;
  }
  return out;
}
