import path from "node:path";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { withWorkflow } from "workflow/next";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

const require = createRequire(import.meta.url);
/** Turbopack resolves loader paths from `.next/`, not the repo root — keep absolute. */
const WORKFLOW_TURBOPACK_LOADER = require.resolve("@workflow/next/loader");

function withAbsoluteWorkflowTurbopackLoader(config: NextConfig): NextConfig {
  const rules = config.turbopack?.rules;
  if (!rules) return config;
  for (const rule of Object.values(rules)) {
    if (!rule || typeof rule !== "object" || !("loaders" in rule)) continue;
    const loaders = rule.loaders;
    if (!Array.isArray(loaders)) continue;
    for (let i = 0; i < loaders.length; i++) {
      const entry = loaders[i];
      if (
        typeof entry === "string" &&
        (entry.includes("@workflow/next") || entry.endsWith("/loader.js"))
      ) {
        loaders[i] = WORKFLOW_TURBOPACK_LOADER;
      }
    }
  }
  return config;
}

/** Tunnel / LAN hostnames that load the dev server cross-origin (see allowedDevOrigins). */
function getAllowedDevOrigins(): string[] {
  const origins = new Set<string>();
  const fromEnv = process.env.ALLOWED_DEV_ORIGINS;
  if (fromEnv) {
    for (const part of fromEnv.split(",")) {
      const trimmed = part.trim();
      if (trimmed) origins.add(trimmed);
    }
  }
  const authUrl = process.env.AUTH_URL;
  if (authUrl) {
    try {
      const host = new URL(authUrl).hostname;
      if (host && host !== "localhost" && host !== "127.0.0.1") {
        origins.add(host);
      }
    } catch {
      /* ignore invalid AUTH_URL */
    }
  }
  return [...origins];
}

const allowedDevOrigins = getAllowedDevOrigins();

/** Origins of the help-video Blob store(s), from help/videos.json. */
function helpVideoOrigins(): string {
  try {
    const manifest = JSON.parse(readFileSync(path.join(process.cwd(), "help/videos.json"), "utf8")) as Record<
      string,
      { mp4: string; vtt: string }
    >;
    const origins = new Set(Object.values(manifest).flatMap((v) => [new URL(v.mp4).origin, new URL(v.vtt).origin]));
    return [...origins].map((o) => ` ${o}`).join("");
  } catch {
    return "";
  }
}

/**
 * Files the in-process name detector (src/lib/privacy/bert-names.ts) loads at
 * runtime that Next's tracer does not follow. Without them the build succeeds
 * and every function fails on first use, so the list was checked by running
 * the model from `.next/standalone`:
 *  - the model, downloaded by scripts/fetch-ner-model.mjs before the build;
 *  - onnxruntime-node's native binary for linux-x64 (45 MB), which it loads by
 *    a computed path, and the CommonJS build of onnxruntime-common it requires;
 *  - sharp's glibc binaries — the tracer picks the musl ones, and
 *    transformers.js imports sharp at load even for text.
 */
const NAME_MODEL_FILES = [
  "./models/distilbert-NER/**/*",
  "./node_modules/onnxruntime-node/package.json",
  "./node_modules/onnxruntime-node/dist/**/*",
  "./node_modules/onnxruntime-node/bin/napi-v6/linux/x64/**/*",
  "./node_modules/onnxruntime-common/**/*",
  "./node_modules/@img/sharp-linux-x64/**/*",
  "./node_modules/@img/sharp-libvips-linux-x64/lib/**/*",
  "./node_modules/@img/sharp-libvips-linux-x64/package.json",
];

const nextConfig: NextConfig = {
  output: "standalone",
  devIndicators: false,
  // Memoizes components and hooks automatically. The editors re-rendered
  // their whole tree on every keystroke (there was no memo anywhere); this
  // fixes that class of problem without hand-written memo/useCallback.
  // Components that break the Rules of React are skipped, not miscompiled —
  // `npm run lint` (react-hooks) reports them. Revert this line to opt out.
  reactCompiler: true,
  ...(allowedDevOrigins.length > 0 && { allowedDevOrigins }),
  // Cache Components (prototype, dashboard only): the static shell of a page
  // prerenders at build and is served at once while its dynamic parts stream.
  // Every page and layout except the dashboard path opts out of instant
  // validation with `export const instant = false` for now.
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Build workers. Next sizes the pool from the host's CPU count, and a shared
    // build host can report dozens of cores: Render's reported 47, which ran the
    // build out of memory with no error message. The Dockerfile sets
    // NEXT_BUILD_CPUS; unset (Vercel, local), Next's own default applies.
    ...(Number.parseInt(process.env.NEXT_BUILD_CPUS ?? "", 10) > 0 && {
      cpus: Number.parseInt(process.env.NEXT_BUILD_CPUS as string, 10),
    }),
    proxyClientMaxBodySize: "200mb",
    optimizePackageImports: ["lucide-react"],
    // Reuse client-router-cached RSC payloads for 30s so back/forward and
    // repeat navigations render instantly from cache instead of re-invoking a
    // server render and flashing loading.tsx. Freshness comes from the pages
    // themselves: the dashboard revalidates in the background after mounting
    // from cache (see dashboard-client.tsx), and the agenda editor's data
    // rides its own TTL-bounded prefetch cache, not this one.
    staleTimes: { dynamic: 30 },
    // DO NOT re-enable `turbopackFileSystemCacheForBuild` without first
    // proving it cannot desync `withWorkflow`.
    //
    // It was on for one day and took every durable workflow in the app down
    // silently. `withWorkflow` is a build-time plugin: it scans source for
    // "use workflow" / "use step" directives and CODE-GENERATES the step
    // endpoints under src/app/.well-known/workflow/ (untracked — they exist
    // only as build output). A persistent module cache restored from an
    // earlier build can serve that pass stale, so the deployed app ends up
    // with a workflow manifest that does not match its source.
    //
    // The failure mode is the worst kind: `start()` returns normally, the
    // route answers 202, the jobs row is written — and then nothing ever
    // executes it. No exception, no log line, no failed job. Every review sat
    // at PENDING with started_at NULL for hours, and the same would have been
    // true of attachment summaries, podcasts, minutes and policy indexing.
    // Confirmed by timeline: the last workflow to complete ran 2026-09-03
    // 20:46, this flag merged 03:26 the next morning, and the first job to
    // never start was 10:56 — with no other build, proxy or instrumentation
    // change in between.
    //
    // Twenty seconds of compile time is not worth a silent, total outage of
    // every background job in the product.
  },
  // NOTE: deliberately NOT setting `typescript.ignoreBuildErrors`.
  //
  // Moving the typecheck out of the build and into CI only works if the CI job
  // can be made a required status check. This is a private repo on the Free
  // plan, which gets neither rulesets nor classic branch protection — so no
  // check can be required, and `next build` failing is the only thing that can
  // actually stop a type error from deploying. It stays in the build.
  //
  // The cost is smaller than it looks: dropping the `googleapis` barrel cut
  // typechecking from 35.4s to 19.1s on its own, because that package ships
  // declarations for all 322 of its API surfaces. Measured warm builds:
  // 1m55s before any of this work, 1m07s now with the typecheck still inside.
  //
  // If the repo ever goes public or onto a paid plan, revisit: set
  // ignoreBuildErrors, and make the `typecheck` job in .github/workflows/ci.yml
  // a required check. Running tsc in parallel with `next build` from the build
  // script is a third option — measured 51s here, but it needs the exit codes
  // plumbed through by hand and it contends for cores on small builders.
  serverExternalPackages: [
    // Heavy server-side document/API libraries. Externalizing them keeps them
    // out of two separate bundling passes: Turbopack's, and the esbuild scan
    // `withWorkflow` runs to discover workflow directives — that plugin reads
    // this same list (see @workflow/next, `externalPackages`). The only client
    // import of a package on this list is pdfjs-dist in pdf-viewer.tsx; that
    // still bundles on the client because this list is server-only.
    "@googleapis/drive",
    "@googleapis/iam",
    "@googleapis/admin",
    "@googleapis/groupssettings",
    "exceljs",
    "mammoth",
    "docx",
    "pdf-parse",
    "pdfjs-dist",
    // pdfjs-dist is also imported by the client PDF viewer (pdf-viewer.tsx).
    // serverExternalPackages only affects the server bundle; the client still
    // bundles the library and loads the worker from /pdf.worker.min.mjs.
    // pdfkit (tagged public-agenda renderer) loads its own .afm font-metric
    // data files via fs at runtime; keep it out of the webpack bundle so those
    // files ship in the standalone node_modules.
    "pdfkit",
    "@react-pdf/renderer",
    "openai",
    "compromise",
    // The in-process name detector (src/lib/privacy/bert-names.ts). Both load
    // native code, so they must not be bundled; see outputFileTracingIncludes
    // for the files the tracer cannot find on its own.
    "@huggingface/transformers",
    "onnxruntime-node",
    "@google-cloud/text-to-speech",
    // DB drivers use dynamic require() which the file tracer can't follow —
    // mark them external so they're included in the standalone node_modules
    "pg",
    "pg-pool",
    "@neondatabase/serverless",
    // drizzle-orm is deliberately NOT on this list. It is an ESM package of
    // small files, and as an external every cold function instance imported
    // it one file at a time: ~100 files for the Postgres core, ~190 once
    // src/lib/auth.ts is in the route (the Auth.js Drizzle adapter imports
    // the MySQL and SQLite dialects too). That was roughly half of the module
    // loading in front of a cold request, in every API route, every page and
    // the proxy. Bundled, the same code is a few chunks. Its drivers are
    // required by literal name in src/lib/db/control.ts, so the bundler
    // follows them; `pg` and the Neon driver they wrap stay external above.
  ],
  // The summary PDF generator reads Inter TTF files from public/fonts/inter
  // at runtime via fs.readFileSync. Static analysis can't follow that, so
  // explicitly include the directory in the function trace.
  outputFileTracingIncludes: {
    "/api/meetings/**": ["./public/fonts/inter/**/*", "./public/fonts/arimo/**/*"],
    // Tenant migrations are read from disk at runtime — by the fleet migrator
    // kicked off in instrumentation.ts, by the admin migrate endpoints, and by
    // tenant provisioning (see provision-tenant.ts, which resolves
    // ./drizzle/tenant). Control migrations run at build time and are not read
    // here, but the whole folder ships since it is small and splitting it
    // invites a path that silently resolves to nothing.
    "/api/**": ["./drizzle/**/*", ...NAME_MODEL_FILES],
    // Background workflows redact whole documents (board summaries, podcast
    // scripts) through the same detector.
    "/.well-known/workflow/**": NAME_MODEL_FILES,
  },
  outputFileTracingExcludes: {
    // sharp (a transformers.js dependency) ships Alpine/musl builds beside the
    // glibc ones Vercel runs; they would add 16 MB to every API function.
    "/api/**": ["./node_modules/@img/*linuxmusl*/**/*"],
    "/.well-known/workflow/**": ["./node_modules/@img/*linuxmusl*/**/*"],
  },
  // Redirect-only platform paths, answered before any function runs. Each used
  // to be a page whose only job was redirect(): a full server render (proxy,
  // shell, auth) just to send the browser somewhere else.
  async redirects() {
    return [
      { source: "/platform", destination: "/platform/tenants", permanent: false },
      { source: "/platform/billing", destination: "/platform/billing/stripe", permanent: false },
      {
        source: "/platform/settings/db-usage",
        destination: "/platform/billing/db-usage",
        permanent: false,
      },
      {
        source: "/platform/settings/ai-usage",
        destination: "/platform/billing/ai-usage",
        permanent: false,
      },
    ];
  },
  /**
   * Self-hosted workflow world (Dockerfile sets BOARDDRIVE_BLOCK_PUBLIC_WORKFLOW
   * at build): the queue routes accept ANY well-formed POST — the Postgres
   * world signs nothing and the route has no authentication — so a public
   * caller could forge or replay a workflow step.
   *
   * The world's own deliveries go to http://localhost:$PORT. Next fills in
   * `x-forwarded-for` from the socket address when a request has none
   * (base-server.js), so a loopback delivery arrives with exactly
   * 127.0.0.1 / ::1. A request that came through a reverse proxy or platform
   * edge carries the client's address instead (or a chain ending in it).
   * Those, and anything with x-real-ip / forwarded set, are rewritten to a path
   * with no route (404). Presence of x-forwarded-for proves nothing — Next adds
   * it — which is why the rule tests the VALUE.
   *
   * A rewrite, not middleware, on purpose: the workflow guide warns that gating
   * these paths in middleware breaks execution, and this never reads the body.
   * `webhook/:token` is left alone (authorized by its token). Off on Vercel,
   * where its own queue delivers.
   *
   * Limit: a proxy that passes a client-supplied X-Forwarded-For through
   * untouched would let a caller claim "127.0.0.1". Railway, Caddy, nginx
   * ($proxy_add_x_forwarded_for) and Traefik overwrite or append, so the value
   * stops being loopback-only; verify yours (docs/self-hosting.md).
   */
  async rewrites() {
    if (process.env.BOARDDRIVE_BLOCK_PUBLIC_WORKFLOW !== "true") return [];
    const blocked = "/api/_blocked-workflow-route";
    const source = "/.well-known/workflow/v1/:route(flow|step)";
    return {
      beforeFiles: [
        // x-forwarded-for anything but a lone loopback address (anchored: ^…$).
        {
          source,
          has: [{ type: "header" as const, key: "x-forwarded-for", value: "(?!(?:::ffff:)?127\\.0\\.0\\.1$|::1$).+" }],
          destination: blocked,
        },
        // Set by edges/proxies; Next never sets these itself.
        { source, has: [{ type: "header" as const, key: "x-real-ip" }], destination: blocked },
        { source, has: [{ type: "header" as const, key: "forwarded" }], destination: blocked },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    // CSP directives shared by every route. Framing-related directives
    // (`frame-ancestors`) are intentionally NOT included here so the
    // attachment file route can set its own permissive `frame-ancestors`
    // without colliding — browsers intersect multiple CSP headers, so the
    // framing lockdown must only be emitted on routes that need it.
    // React/Next.js use eval() only in development (for richer error overlays
    // and HMR); production needs neither, so 'unsafe-eval' is dropped there to
    // remove an eval-based code-execution sink. 'unsafe-inline' for scripts
    // can only be dropped by migrating to a per-request nonce CSP — which on
    // this app would force every page into dynamic rendering and requires
    // keeping 'unsafe-inline' for styles anyway (CSP nonces don't cover React
    // inline style= attributes). Tracked as a separate, runtime-tested change.
    const isDev = process.env.NODE_ENV === "development";
    // A local district's S3-compatible store (LOCAL_STORAGE_ENDPOINT, e.g.
    // MinIO on localhost) — browser uploads PUT straight to it, so it has to
    // be in connect-src like the Neon hosts below. Unset in production.
    let localStorageOrigin = "";
    try {
      if (process.env.LOCAL_STORAGE_ENDPOINT) {
        const endpoint = new URL(process.env.LOCAL_STORAGE_ENDPOINT);
        localStorageOrigin = ` ${endpoint.origin}`;
        // Virtual-host S3 stores (Railway buckets, AWS) presign to
        // https://<bucket>.<endpoint host>, a different origin from the
        // endpoint itself. Same provider, so allow its subdomains too.
        if (endpoint.protocol === "https:" && !/^[\d.]+$/.test(endpoint.hostname)) {
          localStorageOrigin += ` https://*.${endpoint.hostname}`;
        }
      }
    } catch {
      /* malformed endpoint: leave it out rather than break every page's CSP */
    }
    // DocAccess (src/lib/docaccess.ts): its helper script, the per-domain
    // manifest it fetches, its stylesheet, and the lightbox iframe that holds
    // its accessible viewer. Loaded only on the public agenda viewer, and only
    // for districts that switch it on, but CSP is one header for the app.
    const docAccess = "https://docaccess.com https://*.docaccess.com";
    const baseCsp = [
      "default-src 'self'",
      // translate.google.com / translate.googleapis.com / www.gstatic.com are
      // the Google Translate website widget (public agenda + archive pages).
      `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://apis.google.com https://accounts.google.com https://vercel.live https://translate.google.com https://translate.googleapis.com https://www.gstatic.com ${docAccess}`,
      `style-src 'self' 'unsafe-inline' ${docAccess}`,
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https://www.gstatic.com https://fonts.gstatic.com",
      // stream.mux.com and *.litix.io are for <mux-player> (DriveConnectVideo):
      // the HLS manifest/segment fetches Chrome/Firefox make through hls.js
      // land here (governed by connect-src, not media-src, since MSE-based
      // playback fetches with fetch()/XHR rather than loading <video src>
      // directly), and litix.io is where the player's built-in Mux Data
      // beacons go. Without these two hosts the player mounts, the manifest
      // request is silently dropped by the browser, and the player fires an
      // `error` event a moment later — which DriveConnectVideo treats as
      // "finished" by design (a broken video must never block Drive setup),
      // so the symptom is a video that flashes and immediately hands off to
      // the checklist, not a visible network error.
      //
      // *.aws.neon.tech is each district's own file bucket: uploads PUT
      // straight from the browser to a presigned URL on the district's branch
      // storage host (br-….storage.c-N.<region>.aws.neon.tech — see
      // /api/storage/upload-token). Without it the upload is dropped before it
      // leaves the browser. Neon object storage is AWS-only, so Azure hosts
      // are not needed.
      `connect-src 'self' https://*.googleapis.com https://accounts.google.com https://vercel.live wss://ws-us3.pusher.com https://translate.google.com https://www.gstatic.com https://stream.mux.com https://*.litix.io https://*.aws.neon.tech${localStorageOrigin} ${docAccess}`,
      // Google Picker and OAuth use iframes; Google Translate injects a (hidden) banner iframe.
      // youtube-nocookie.com is the AI Minute Maker's recording preview
      // (generate-narrative-modal.tsx): the secretary checks it is the right
      // meeting and that CC is offered before using the URL.
      // blob: is the document viewer's PDF preview: every non-iOS browser
      // fetches the file and frames a same-origin blob: URL rather than the
      // network URL (see willFetchBlob in document-viewer.tsx). Firefox
      // enforces blob: against frame-src strictly, where Chrome and Safari
      // let it through under 'self' — so omitting it blocked the iframe on
      // Firefox alone, after the download had already finished. The symptom
      // is a progress bar reaching 100% and then a blank white pane, since a
      // CSP-blocked frame paints nothing and fires no error the viewer sees.
      `frame-src 'self' blob: https://accounts.google.com https://docs.google.com https://drive.google.com https://vercel.live https://translate.google.com https://translate.googleapis.com https://www.youtube-nocookie.com ${docAccess}`,
      // <mux-player>'s <video> element loads Safari's native HLS URL directly
      // (https://stream.mux.com/...) and, on every other browser, hls.js
      // attaches MSE's own blob: URL as the element's src — neither is
      // covered by connect-src, and with no media-src declared at all this
      // fell back to default-src 'self', blocking both.
      //
      // The help store is the public Vercel Blob store the help guides' videos
      // and captions are served from (src/lib/help/guides.ts); "Watch video"
      // plays them in place, and <track> captions are governed by media-src
      // too. Only that store's own origin, read from help/videos.json.
      `media-src 'self' blob: https://stream.mux.com${helpVideoOrigins()}`,
      "object-src 'none'",
      "base-uri 'self'",
      // 'self' for the attachment prefetch service worker (registered from a
      // same-origin script URL); blob: for hls.js's own demuxing worker,
      // which it spawns from a blob: URL it builds from its bundled source
      // rather than fetching one. hls.js degrades to main-thread demuxing
      // without it rather than failing outright, but there's no reason to
      // pay that cost by leaving it blocked.
      "worker-src 'self' blob:",
    ].join("; ");

    return [
      {
        // Every route except the pasted-HTML renderer
        // (/api/attachments/[id]/render). That route sets its own complete
        // policy — sandboxed, frame-ancestors 'self', the paste CDNs, no
        // referrer — and browsers enforce EVERY CSP a response carries, so
        // this one on top blocked the CDN scripts the paste policy allows,
        // and (with the rule below) its framing: snippets rendered blank.
        // The optional leading segment is the district slug: these rules match
        // the path as requested, and the app requests /{slug}/api/... .
        source: "/((?!(?:[^/]+/)?api/attachments/[^/]+/render$).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // REPORT-ONLY, deliberately. This used to be sent as the enforced
          // Content-Security-Policy, but the framing rule below sets the same
          // header and Next keeps only the LAST rule's value for a repeated
          // key — so `frame-ancestors 'none'` replaced this on every route and
          // the policy has never been enforced, or tested. Browsers now report
          // what it WOULD block to /api/csp-report (logged, nothing stored)
          // while enforcing nothing new. Once the reports are clean, fold
          // `frame-ancestors 'none'` into it and send it as the enforced
          // header — keeping the /file and /render exemptions.
          { key: "Content-Security-Policy-Report-Only", value: `${baseCsp}; report-uri /api/csp-report` },
        ],
      },
      {
        // Framing lockdown for every route EXCEPT the two the document viewer
        // frames from this origin: the attachment file proxy and the
        // pasted-HTML renderer, which need `frame-ancestors 'self'` instead of
        // `'none'` (/render sets its own). Negative lookahead keeps this
        // wildcard from matching them.
        source: "/((?!(?:[^/]+/)?api/attachments/[^/]+/(?:file|render)$).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
      {
        // Allow same-origin framing of the attachment file proxy so the
        // document viewer can stream PDFs directly into an iframe without
        // the memory-heavy fetch-to-blob workaround.
        source: "/api/attachments/:attachmentId/file",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
        ],
      },
      {
        // The same, for the district-prefixed path the app actually requests.
        source: "/:slug/api/attachments/:attachmentId/file",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
        ],
      },
    ];
  },
};

// No `lazyDiscovery` here: workflow is pinned to 4.x (see package.json) and
// @workflow/next 4 has no such option -- it is absent from its types and
// nothing in the package reads it. When moving back to workflow 5, restore it
// as `workflows: { lazyDiscovery: process.env.NODE_ENV === "production" }`:
// build-time only, because under `next dev` (Next 16.2.9, @workflow/next
// 4.0.10) the deferred builder never reported its entries ready and held every
// /.well-known/workflow/v1/{flow,step} request open forever.
const withWorkflowPlugin = withWorkflow(nextConfig);

async function workflowConfig(phase: string, ctx: { defaultConfig: NextConfig }) {
  const config = await withWorkflowPlugin(phase, ctx);
  return withAbsoluteWorkflowTurbopackLoader(config);
}

// Sentry build step: uploads source maps so stack traces resolve to src/ files,
// then deletes them so the deployment never serves them. Without
// SENTRY_AUTH_TOKEN (local builds, forks) the upload is skipped and the build
// still succeeds. Runtime options and what is deliberately off: src/lib/sentry/.
export default withSentryConfig(workflowConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  telemetry: false,
  widenClientFileUpload: true,
  sourcemaps: { deleteSourcemapsAfterUpload: true },
  // Browser reports go to our own origin and are forwarded server-side, so the
  // CSP needs no Sentry host and ad blockers do not drop them. Fixed string so
  // the proxy matcher can exclude it.
  tunnelRoute: "/monitoring",
  // Error reporting only (see src/lib/sentry/options.ts), so the tracing,
  // replay and debug-logging code is dropped from the browser bundle that
  // every page loads.
  bundleSizeOptimizations: {
    excludeTracing: true,
    excludeDebugStatements: true,
    excludeReplayIframe: true,
    excludeReplayShadowDom: true,
    excludeReplayWorker: true,
  },
});
