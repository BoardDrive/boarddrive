import { NextRequest } from "next/server";

/**
 * POST /api/csp-report — where browsers send Content-Security-Policy
 * violations (the `report-uri` of the Report-Only policy in next.config.ts).
 *
 * The full policy has never been enforced (see the note there), so it is being
 * rolled out report-only first: these log lines are how we learn what it would
 * block before switching it on. Public and unslugged on purpose — anonymous
 * public-agenda pages report too — so it trusts nothing in the body: the read
 * is capped, nothing is stored, and only the directive, the page path and the
 * blocked source's origin are logged (no query strings, no page content).
 * Identical violations are logged once per instance so a busy page cannot
 * flood the logs. Always 204: a browser has nothing to do with an error.
 */

const MAX_BODY_BYTES = 16 * 1024;
const MAX_REMEMBERED = 500;
const seen = new Set<string>();

type Violation = {
  directive: string;
  page: string;
  blocked: string;
  source: string;
};

/** Origin (or a bare keyword like "inline"/"eval") — never a full URL. */
function originOf(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  try {
    return new URL(value).origin;
  } catch {
    return value.slice(0, 40);
  }
}

function pathOf(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  try {
    return new URL(value).pathname.slice(0, 200);
  } catch {
    return "";
  }
}

function toViolation(r: Record<string, unknown>): Violation {
  return {
    directive: String(r["effective-directive"] ?? r["violated-directive"] ?? r.effectiveDirective ?? "").split(" ")[0].slice(0, 60),
    page: pathOf(r["document-uri"] ?? r.documentURL),
    blocked: originOf(r["blocked-uri"] ?? r.blockedURL),
    source: originOf(r["source-file"] ?? r.sourceFile),
  };
}

function parse(text: string): Violation[] {
  const body: unknown = JSON.parse(text);
  // report-uri: { "csp-report": {...} }
  if (body && typeof body === "object" && !Array.isArray(body) && "csp-report" in body) {
    return [toViolation((body as { "csp-report": Record<string, unknown> })["csp-report"] ?? {})];
  }
  // Reporting API: [{ type: "csp-violation", body: {...} }, ...]
  if (Array.isArray(body)) {
    return body
      .filter((r) => r && typeof r === "object" && (r as { type?: string }).type === "csp-violation")
      .slice(0, 20)
      .map((r) => toViolation(((r as { body?: Record<string, unknown> }).body ?? {})));
  }
  return [];
}

export async function POST(request: NextRequest) {
  try {
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_BODY_BYTES) return new Response(null, { status: 204 });
    const text = (await request.text()).slice(0, MAX_BODY_BYTES);
    for (const v of parse(text)) {
      if (!v.directive) continue;
      const key = `${v.directive}|${v.blocked}|${v.page}`;
      if (seen.has(key)) continue;
      if (seen.size >= MAX_REMEMBERED) seen.clear();
      seen.add(key);
      console.warn("[/api/csp-report] would block:", JSON.stringify(v));
    }
  } catch {
    // Malformed report: nothing to learn from it.
  }
  return new Response(null, { status: 204 });
}
