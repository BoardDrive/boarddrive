/**
 * Phase 0 of docs/vercel-oidc-google-plan.md, as a route you deploy and hit.
 *
 * `src/lib/google/federation-exchange.test.ts` proves the request shapes and the
 * refresh behaviour offline. Three things it cannot prove need a real Vercel
 * function talking to real Google, and this is where they get answered:
 *
 *   1. Does STS accept this deployment's OIDC token against the pool provider —
 *      i.e. are the issuer, audience and attribute condition right?
 *   2. Does impersonation actually work, for the platform account AND for a
 *      district's own account (`?tenant=<slug>`)?
 *   3. Is the Vercel request context still there for work that outlives the
 *      response (`?waitUntil=1`) — the risk called out in plan §4.1?
 *
 * Diagnostic, not product: platform-admin only, `no-store`, and it never returns
 * a token — only claims, timings and outcomes. Delete it, or leave it as the
 * thing you hit after changing the pool configuration. It is safe to deploy
 * before federation is switched on: with nothing configured it reports which
 * env vars are missing instead of failing.
 *
 * Read it top to bottom — the checks are ordered so the first FAIL is the one
 * to fix; later checks depend on earlier ones.
 */
import { NextRequest, NextResponse, connection } from "next/server";
import { eq } from "drizzle-orm";
import { drive as driveApi } from "@googleapis/drive";
import { admin as adminApi } from "@googleapis/admin";
import { getVercelOidcToken } from "@vercel/oidc";
import { waitUntil } from "@vercel/functions";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { getTenantSetting } from "@/lib/settings";
import { platformFetch } from "@/lib/google/gaxios-fetch";
import {
  federationConfig,
  federatedPrincipalSet,
  federatedAuth,
  federatedAccessToken,
  platformServiceAccountEmail,
} from "@/lib/google/federation";
import { federatedWorkspaceAdminAuth } from "@/lib/google/workspace-dwd";
import { getServiceAccountInfo } from "@/lib/google/tenant-service-account";

export const maxDuration = 60;

const TAG = "[federation-check]";
const DRIVE_SCOPE = ["https://www.googleapis.com/auth/drive"];
const CLOUD_PLATFORM = ["https://www.googleapis.com/auth/cloud-platform"];
const WORKSPACE_ADMIN = ["https://www.googleapis.com/auth/admin.directory.group"];

type Status = "pass" | "fail" | "skip";
interface Check {
  name: string;
  status: Status;
  detail: string;
  data?: Record<string, unknown>;
  ms?: number;
}

async function check(
  name: string,
  run: () => Promise<Omit<Check, "name" | "status" | "ms"> & { status?: Status }>
): Promise<Check> {
  const started = Date.now();
  try {
    const result = await run();
    return { name, status: result.status ?? "pass", ...result, ms: Date.now() - started };
  } catch (err) {
    return {
      name,
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
      ms: Date.now() - started,
    };
  }
}

/**
 * Claims out of the OIDC token WITHOUT verifying it.
 *
 * Safe here and nowhere else: we are not making an authorization decision from
 * these, we are showing an operator what Google will be matching the provider's
 * attribute condition against. Google does the verifying.
 */
function decodeClaims(token: string): Record<string, unknown> {
  const payload = token.split(".")[1];
  if (!payload) throw new Error("token is not a JWT");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

export async function GET(req: NextRequest) {
  // Was `dynamic = "force-dynamic"`. Cache Components rejects that config, and
  // without it the build would run this handler's queries while prerendering.
  await connection();
  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const url = new URL(req.url);
  const tenantSlug = url.searchParams.get("tenant");
  const runDwd = url.searchParams.get("dwd") === "1";
  const runWaitUntil = url.searchParams.get("waitUntil") === "1";

  const checks: Check[] = [];
  const cfg = federationConfig();
  const platformSa = platformServiceAccountEmail();

  // 1 — configuration. Everything downstream is meaningless without it.
  checks.push(
    await check("config", async () => {
      const missing = [
        !cfg && "GCP_WORKLOAD_IDENTITY_PROJECT_NUMBER / _POOL_ID / _PROVIDER_ID",
        !platformSa && "GCP_PLATFORM_SERVICE_ACCOUNT_EMAIL",
      ].filter(Boolean);
      if (missing.length) {
        return { status: "fail" as const, detail: `not configured: ${missing.join(", ")}` };
      }
      return {
        detail: "pool and platform service account configured",
        data: {
          audience:
            `//iam.googleapis.com/projects/${cfg!.projectNumber}/locations/global` +
            `/workloadIdentityPools/${cfg!.poolId}/providers/${cfg!.providerId}`,
          principalSet: federatedPrincipalSet(),
          impersonates: platformSa,
        },
      };
    })
  );

  // 2 — the OIDC token and its claims. This is what the provider's attribute
  // mapping and condition are matched against, so an operator setting those up
  // in GCP should copy the values from here rather than guess them.
  const tokenCheck = await check("oidc-token", async () => {
    const token = await getVercelOidcToken();
    const claims = decodeClaims(token);
    const exp = typeof claims.exp === "number" ? claims.exp : null;
    return {
      detail: "token present in request context",
      data: {
        iss: claims.iss,
        aud: claims.aud,
        sub: claims.sub,
        owner: claims.owner,
        project: claims.project,
        environment: claims.environment,
        expiresInSeconds: exp ? exp - Math.floor(Date.now() / 1000) : null,
      },
    };
  });
  checks.push(tokenCheck);

  const canExchange = cfg && platformSa && tokenCheck.status === "pass";

  // 3 — STS exchange + impersonation of the platform account.
  const exchange = await check("exchange", async () => {
    if (!canExchange) return { status: "skip" as const, detail: "config or token unavailable" };
    const token = await federatedAccessToken(platformSa!, CLOUD_PLATFORM);
    return { detail: `impersonated ${platformSa}`, data: { tokenLength: token.length } };
  });
  checks.push(exchange);

  // 4 — the impersonated identity actually works against Drive. An exchange can
  // succeed while the account is a member of nothing.
  checks.push(
    await check("platform-drive", async () => {
      if (exchange.status !== "pass") return { status: "skip" as const, detail: "exchange failed" };
      const client = driveApi({
        version: "v3",
        auth: federatedAuth(platformSa!, DRIVE_SCOPE),
        fetchImplementation: platformFetch,
      });
      const res = await client.files.list({
        pageSize: 1,
        fields: "files(id)",
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
      return { detail: `Drive API answered (${res.data.files?.length ?? 0} file(s) visible)` };
    })
  );

  // 5 — a DISTRICT's own account, which is the case that has to work before
  // Phase 3 converts anyone.
  checks.push(
    await check("tenant-drive", async () => {
      if (!tenantSlug) return { status: "skip" as const, detail: "pass ?tenant=<slug> to run" };
      if (exchange.status !== "pass") return { status: "skip" as const, detail: "exchange failed" };

      const tenant = await getControlDb().query.tenants.findFirst({
        where: eq(tenants.slug, tenantSlug),
        columns: { id: true, slug: true },
      });
      if (!tenant) return { status: "fail" as const, detail: `no tenant with slug ${tenantSlug}` };

      const info = await getServiceAccountInfo(tenant.id);
      if (!info?.clientEmail) {
        return { status: "fail" as const, detail: "district has no service account on record" };
      }
      const rootFolderId = await getTenantSetting("driveRootFolderId", tenant.id);
      if (!rootFolderId) {
        return { status: "fail" as const, detail: "district has no Drive root folder set" };
      }

      const client = driveApi({
        version: "v3",
        auth: federatedAuth(info.clientEmail, DRIVE_SCOPE),
        fetchImplementation: platformFetch,
      });
      const folder = await client.files.get({
        fileId: rootFolderId,
        fields: "id,name",
        supportsAllDrives: true,
      });
      return {
        detail: `impersonated ${info.clientEmail} and read "${folder.data.name}"`,
        data: { federated: info.federated, verifiedAt: info.verifiedAt },
      };
    })
  );

  // 6 — domain-wide delegation through signJwt, the one hand-rolled flow.
  checks.push(
    await check("workspace-dwd", async () => {
      if (!runDwd) return { status: "skip" as const, detail: "pass ?dwd=1 to run" };
      if (exchange.status !== "pass") return { status: "skip" as const, detail: "exchange failed" };
      const adminEmail = process.env.GOOGLE_WORKSPACE_ADMIN_EMAIL?.trim();
      if (!adminEmail) {
        return { status: "skip" as const, detail: "GOOGLE_WORKSPACE_ADMIN_EMAIL not set" };
      }
      const client = adminApi({
        version: "directory_v1",
        auth: await federatedWorkspaceAdminAuth(platformSa!, adminEmail, WORKSPACE_ADMIN),
        fetchImplementation: platformFetch,
      });
      await client.groups.list({ customer: "my_customer", maxResults: 1 });
      return { detail: `Directory API answered as ${adminEmail}` };
    })
  );

  // 7 — the cache is doing its job. A cold exchange is two round trips; every
  // Drive call paying that would be a latency regression, not just a cost.
  checks.push(
    await check("token-cache", async () => {
      if (exchange.status !== "pass") return { status: "skip" as const, detail: "exchange failed" };
      const started = Date.now();
      await federatedAccessToken(platformSa!, CLOUD_PLATFORM);
      const repeatMs = Date.now() - started;
      // An absolute ceiling, not "repeatMs <= exchange.ms" — that comparison
      // looked right but wasn't: a serverless isolate can already be warm from
      // an earlier request, in which case `exchange` above ALSO hit the cache
      // and reports near-0ms, and any single-digit jitter on this call then
      // fails the check despite caching working correctly. A cached client
      // answers in low single-digit ms; a real re-exchange (STS +
      // impersonation) is consistently 100ms+ in practice, so a generous
      // absolute bound distinguishes "cached" from "re-exchanged" without
      // being sensitive to what state the isolate was already in.
      return {
        detail: `first call this request: ${exchange.ms}ms, repeat: ${repeatMs}ms`,
        data: { firstCallMs: exchange.ms, repeatMs },
        status: repeatMs <= 50 ? ("pass" as const) : ("fail" as const),
      };
    })
  );

  // 8 — the open question the offline harness cannot answer: is the request
  // context still readable AFTER the response is sent? If it is not, background
  // work that outlives its request cannot refresh a token, and anything using
  // waitUntil has to mint before responding.
  if (runWaitUntil) {
    waitUntil(
      (async () => {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          const token = await getVercelOidcToken();
          console.log(
            `${TAG}[waitUntil] PASS — OIDC token still readable after the response (len ${token.length})`
          );
        } catch (err) {
          console.error(
            `${TAG}[waitUntil] FAIL — no OIDC token after the response:`,
            err instanceof Error ? err.message : err
          );
        }
      })()
    );
  }

  const failed = checks.filter((c) => c.status === "fail");
  return NextResponse.json(
    {
      summary: failed.length ? `${failed.length} check(s) failed` : "all checks passed",
      failed: failed.map((c) => c.name),
      checks,
      waitUntil: runWaitUntil
        ? `scheduled — read the runtime logs for "${TAG}[waitUntil]" in ~5s`
        : "pass ?waitUntil=1 to run",
    },
    { status: failed.length ? 500 : 200, headers: { "Cache-Control": "no-store" } }
  );
}
