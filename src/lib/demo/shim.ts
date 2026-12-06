"use client";

import { DEMO_API_PREFIX, isDemoPath } from "./constants";
import { handleDemoRequest, isDemoLock } from "./api";
import { showDemoNotice } from "./notice";

/**
 * Installs the demo's fetch interceptor.
 *
 * It claims two things and passes everything else through untouched: calls to
 * `/demo/api/...` (which is every call `createApi("demo")` builds), and any
 * call to `/api/...` made while the visitor is on a demo page (which is how
 * the few components that fetch without a tenant prefix are kept off the
 * network). Next's own RSC payloads, fonts and outbound links are untouched.
 *
 * Why a fetch shim rather than props: the agenda editor and item editor reach
 * their data through `createApi(tenantSlug)` and a handful of direct fetches
 * spread across five large components. Threading an injected client through
 * all of them would mean editing the real editor for the demo's benefit — the
 * one thing that guarantees the demo and the product drift apart. Owning the
 * URL prefix instead leaves those components byte-for-byte the ones a paying
 * district uses.
 *
 * A path the table does not claim answers 404 here rather than falling through
 * to the network. `/demo` is a RESERVED_PATH, so such a request could only
 * ever 404 against Next anyway — answering locally just makes the failure
 * immediate and keeps `demo-locked` the only refusal a component can see.
 */

let installedFetch: typeof globalThis.fetch | null = null;

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method;
  if (typeof input !== "string" && !(input instanceof URL)) return input.method;
  return "GET";
}

async function requestBody(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Record<string, unknown> | null> {
  const rawBody =
    init?.body ??
    (typeof input !== "string" && !(input instanceof URL)
      ? await input.clone().text().catch(() => null)
      : null);
  if (typeof rawBody !== "string" || rawBody.length === 0) return null;
  try {
    return JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Installs the shim if it is not already installed, and answers to being
 * called again with nothing.
 *
 * Called from the demo layout's render rather than an effect, deliberately:
 * child effects run BEFORE a parent's, so an effect here would install after
 * the editor below had already fired its first data fetch. It is idempotent
 * and client-only, and it is never removed — the shim claims one URL prefix
 * that only the demo produces, so leaving it in place after a client-side
 * navigation away from /demo changes nothing about any other page.
 */
export function ensureDemoApiShim(): void {
  if (typeof window === "undefined" || installedFetch) return;

  const passthrough = window.fetch.bind(window);

  const demoFetch = async function demoFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    let pathname: string;
    let query: URLSearchParams;
    try {
      const url = new URL(requestUrl(input), window.location.origin);
      pathname = url.pathname;
      query = url.searchParams;
    } catch {
      return passthrough(input, init);
    }

    // Two ways a call belongs to the demo. The prefixed one is everything
    // built by `createApi("demo")`. The bare one catches the handful of
    // components that fetch `/api/...` with no tenant prefix at all — the
    // guided tour, the nav's meeting-date lookup — which would otherwise leave
    // the browser and hit the real API with no tenant context. Anchoring the
    // second on the page the visitor is actually looking at is what keeps the
    // shim inert everywhere else, including after a client-side navigation off
    // /demo, and makes containment a property of being in the demo rather than
    // of every call site having remembered a prefix.
    const prefixed = pathname.startsWith(DEMO_API_PREFIX);
    const bareOnDemoPage =
      pathname.startsWith("/api/") && isDemoPath(window.location.pathname);
    if (!prefixed && !bareOnDemoPage) {
      return passthrough(input, init);
    }

    const path = prefixed
      ? pathname.slice(DEMO_API_PREFIX.length)
      : pathname.slice("/api/".length);
    const method = requestMethod(input, init);
    const body = await requestBody(input, init);

    let result: ReturnType<typeof handleDemoRequest>;
    try {
      result = handleDemoRequest(method, path, body, query);
    } catch (err) {
      console.error("[demo] request failed:", method, path, err);
      return json(500, { error: "Something went wrong in the demo." });
    }

    if (!result) {
      // A path the table doesn't claim reaches the visitor as a silent 404 —
      // usually an endpoint the editor gained after the demo last caught up.
      if (process.env.NODE_ENV !== "production") {
        console.warn("[demo] unhandled request:", method, path);
      }
      return json(404, {
        error: "That part of BoardDrive isn't in the demo.",
      });
    }

    const { status, body: payload, raw } = result;
    if (raw) {
      const copy = new Uint8Array(raw.bytes);
      const headers: Record<string, string> = {
        "Content-Type": raw.contentType,
        "Content-Length": String(copy.byteLength),
      };
      if (raw.filename) {
        headers["Content-Disposition"] = `inline; filename="${raw.filename.replace(/"/g, "")}"`;
      }
      return new Response(copy, { status, headers });
    }
    if (isDemoLock(payload)) {
      showDemoNotice({ kind: "server", feature: payload.feature });
    }

    return json(status, payload);
  };

  installedFetch = demoFetch as typeof globalThis.fetch;
  window.fetch = installedFetch;
}
