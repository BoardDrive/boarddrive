import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getPlatformSetting, getTenantSettingFresh, clearSettingsCache } from "@/lib/settings";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { proEnabled } from "@/lib/config";
import { getServiceAccountAuth, clearAuthCache } from "@/lib/google/credentials";
import {
  platformFederationConfigured,
  platformServiceAccountEmail,
} from "@/lib/google/federation";
import { getFileMetadata, uploadFile } from "@/lib/google/drive";
import { setupCredentialForTenant, driveShareEmailFor } from "@/lib/google/drive-credential";
import { markVerifiedByProof } from "@/lib/google/tenant-service-account";
import { AI_PROVIDER_DEFAULTS } from "@/ee";
import { drive as driveApi } from "@googleapis/drive";
import { platformFetch } from "@/lib/google/gaxios-fetch";
import OpenAI from "openai";
import { resolveGatewayCredential, type GatewayCredential } from "@/lib/ai-credentials";

function ok(message: string) {
  return NextResponse.json({ ok: true, message });
}

// "needs-share" is the one code the Drive folder picker's auto-save modal
// treats specially — it shows the share email with a copy button instead of
// just the sentence. Every other failure here just renders `message` as-is.
function fail(message: string, code?: "needs-share") {
  return NextResponse.json({ ok: false, message, code });
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ type: string }> }
) {
  const authResult = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in authResult) return authResult.response;

  const { type } = await params;

  // Only the "ai" test spends provider budget, so it is the only one behind
  // the Pro floor. This used to gate every type except the two Drive ones,
  // which meant a DEFAULT district could not check its own Google OAuth or
  // service-account wiring — configuration it has on every plan.
  //
  // Platform admins are exempt: they hit this from unslugged
  // /platform/settings with no tenant headers, so getTenantPlan() would read
  // DEFAULT and falsely 403.
  if (type === "ai" && authResult.user.role !== "PLATFORM_ADMIN") {
    const plan = await getTenantPlan();
    if (!proEnabled(plan)) {
      return NextResponse.json(
        { error: "Testing the AI connection requires the paid plan" },
        { status: 403 }
      );
    }
  }

  const tenantId = await getTenantId().catch(() => null);

  try {
    switch (type) {
      case "google-oauth":
        return await testGoogleOAuth(authResult.user.id, tenantId);
      case "service-account":
        return await testServiceAccount(tenantId);
      case "drive-folder":
        return await testDriveFolder(tenantId);
      case "drive-upload":
        return await testDriveUpload(tenantId);
      case "ai":
        return await testAI(tenantId);
      default:
        return NextResponse.json({ error: "Unknown test type" }, { status: 400 });
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return fail(`Internal error: ${msg}`);
  }
}

async function testGoogleOAuth(_userId: string, _tenantId: string | null) {
  const [clientId, clientSecret] = await Promise.all([
    getPlatformSetting("googleClientId"),
    getPlatformSetting("googleClientSecret"),
  ]);

  if (!clientId && !clientSecret) {
    return fail("Google Client ID and Secret are not configured");
  }
  if (!clientId) return fail("Google Client ID is not configured");
  if (!clientSecret) return fail("Google Client Secret is not configured");

  if (!clientId.endsWith(".apps.googleusercontent.com")) {
    return fail("Google Client ID looks invalid — it should end with .apps.googleusercontent.com");
  }

  // Probe Google's token endpoint with a dummy code exchange.
  // Valid credentials → Google returns "invalid_grant" (code is fake but creds are recognized).
  // Invalid credentials → Google returns "invalid_client".
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "authorization_code",
        code: "test_credential_check",
        redirect_uri: "http://localhost",
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const data = await res.json() as { error?: string };

    if (data.error === "invalid_grant") {
      return ok("Credentials are valid — Client ID and Secret are recognized by Google");
    }
    if (data.error === "invalid_client") {
      return fail("Invalid credentials — Client ID or Secret is incorrect");
    }
    if (data.error === "redirect_uri_mismatch") {
      // Credentials are valid, redirect URI just isn't whitelisted (expected)
      return ok("Credentials are valid — Client ID and Secret are recognized by Google");
    }
    return fail(`Unexpected response from Google: ${data.error ?? "unknown error"}`);
  } catch (e) {
    if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) {
      return fail("Timeout — could not reach Google's OAuth servers");
    }
    return fail(`Connection error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function testServiceAccount(_tenantId: string | null) {
  let serviceAuth: Awaited<ReturnType<typeof getServiceAccountAuth>>;
  try {
    serviceAuth = await getServiceAccountAuth();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof SyntaxError || msg.toLowerCase().includes("json")) {
      return fail(`Invalid JSON — ${msg}`);
    }
    return fail(`Service account error: ${msg}`);
  }

  if (!serviceAuth) {
    return fail("Service account key is not configured");
  }

  // A federated deployment holds no key, so "key expired" would send an admin
  // looking for something that does not exist. Name what is actually in use.
  const federatedAs = platformFederationConfigured() ? platformServiceAccountEmail() : null;

  try {
    const drive = driveApi({ version: "v3", auth: serviceAuth, fetchImplementation: platformFetch });
    await drive.files.list({ pageSize: 1, fields: "files(id)" });
    return ok(
      federatedAs
        ? `Connected — Drive API authenticated as ${federatedAs} (workload identity federation)`
        : "Connected — Drive API authenticated successfully"
    );
  } catch (e) {
    const status = (e as { response?: { status?: number } })?.response?.status;
    const msg = e instanceof Error ? e.message : String(e);
    if (status === 401) {
      return fail(
        federatedAs
          ? `Authentication failed — check that ${federatedAs} grants roles/iam.workloadIdentityUser to this deployment's principal`
          : "Authentication failed — key may be expired or revoked"
      );
    }
    if (status === 403) return fail("Permission denied — ensure the Drive API is enabled in Google Cloud Console");
    return fail(`Drive API error: ${msg}`);
  }
}

async function testDriveFolder(tenantId: string | null) {
  // Fresh, not cached: this runs seconds after the setup flow saved the folder,
  // and a cached miss from before that save is not an answer worth reporting.
  // See getTenantSettingFresh.
  const folderId = tenantId
    ? await getTenantSettingFresh("driveRootFolderId", tenantId)
    : await getPlatformSetting("driveRootFolderId");
  if (!folderId) return fail("Drive root folder ID is not configured");

  // Check with this district's own credential once it has a verified one, and
  // name that same account in the "needs-share" message below — otherwise a
  // district already sharing the folder with its own account (not the shared
  // platform one) sees this test fail and gets pointed at the wrong email.
  const cred = await setupCredentialForTenant(tenantId);
  const shareEmail = await driveShareEmailFor(tenantId);

  try {
    const metadata = await getFileMetadata(cred, folderId);
    if (metadata.mimeType !== "application/vnd.google-apps.folder") {
      return fail("ID found but it is not a folder — check that you pasted a folder URL, not a file URL");
    }
    // Items in a Shared Drive have driveId populated. Items in My Drive do not.
    // Service accounts can't store files in My Drive (no quota), so uploads will
    // fail unless the folder is inside a Shared Drive.
    const driveId = (metadata as { driveId?: string }).driveId;
    if (!driveId) {
      return fail(
        `Found folder "${metadata.name}" — but it is NOT in a Shared Drive (My Drive folder). ` +
          `Uploads will fail with a storage-quota error. Move to a Shared Drive.`
      );
    }
    return ok(`Connected — folder "${metadata.name}" is in Shared Drive ${driveId}`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("not configured")) {
      return fail("Service account key is not configured — set it in the Drive & Picker section first");
    }
    const status = (e as { response?: { status?: number } })?.response?.status;
    if (status === 404 || msg.toLowerCase().includes("file not found")) {
      return fail("Folder not found — check the ID and confirm it exists in Drive");
    }
    if (status === 403) {
      return fail(`Access denied — add ${shareEmail} to the Shared Drive as a Content Manager (or higher).`, "needs-share");
    }
    return fail(`Drive error: ${msg}`);
  }
}

async function testDriveUpload(tenantId: string | null) {
  // Fresh, not cached: this runs seconds after the setup flow saved the folder,
  // and a cached miss from before that save is not an answer worth reporting.
  // See getTenantSettingFresh.
  const folderId = tenantId
    ? await getTenantSettingFresh("driveRootFolderId", tenantId)
    : await getPlatformSetting("driveRootFolderId");
  if (!folderId) return fail("Drive root folder ID is not configured");

  // Same reasoning as testDriveFolder above: check and report against this
  // district's own credential once it has a verified one.
  const cred = await setupCredentialForTenant(tenantId);
  const shareEmail = await driveShareEmailFor(tenantId);

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `BoardDrive test upload ${timestamp}.txt`;
  const content = Buffer.from(
    `BoardDrive test upload\n` +
      `=====================\n\n` +
      `This file was created at ${new Date().toISOString()} to verify that the\n` +
      `BoardDrive service account can upload to your configured Drive folder.\n\n` +
      `If you can see this file, your Shared Drive and folder are set up correctly.\n` +
      `You can safely delete it.\n`,
    "utf8"
  );

  try {
    const file = await uploadFile(cred, fileName, "text/plain", content, folderId);

    // A successful write under this district's OWN key is exactly what
    // verification attests, so record it instead of making someone perform the
    // identical probe again from /platform/tenants.
    //
    // Skipping this left a state where everything an admin could see said the
    // setup was fine and nothing worked: this test runs under
    // setupCredentialForTenant (a stored key, verified or not) while real
    // uploads run under credentialForTenant (verified only). An unverified
    // district therefore passed "Test connection" on its own account and then
    // served traffic on the platform account — which, for a district
    // provisioned with its own key from the start, was never added to their
    // Shared Drive at all. Every upload 404'd on the root folder while the
    // test button stayed green.
    if (cred.kind === "tenant") {
      try {
        if (await markVerifiedByProof(cred.tenantId)) {
          clearAuthCache();
          clearSettingsCache();
        }
      } catch (e) {
        // The write succeeded, which is what the admin asked about. Failing to
        // record it is worth a log, not a red result.
        console.error("[/api/admin/settings/test] could not record verification:", e);
      }
    }

    return NextResponse.json({
      ok: true,
      message: `Uploaded "${file.name}" — open it in Drive to verify.`,
      link: file.webViewLink || undefined,
      linkText: "View test file",
    });
  } catch (e) {
    const status = (e as { response?: { status?: number } })?.response?.status;
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("not configured")) {
      return fail("Service account key is not configured — set it in the Drive & Picker section first");
    }
    if (status === 404 || msg.toLowerCase().includes("file not found")) {
      return fail("Folder not found — check the ID and confirm it exists in Drive");
    }
    if (status === 403) {
      return fail(`Access denied — add ${shareEmail} to the Shared Drive as a Content Manager (or higher).`, "needs-share");
    }
    if (
      msg.toLowerCase().includes("storage quota") ||
      msg.toLowerCase().includes("storagequotaexceeded") ||
      msg.toLowerCase().includes("service accounts do not have storage quota")
    ) {
      return fail("Upload failed — folder must live inside a Shared Drive (service accounts have no My Drive quota)");
    }
    return fail(`Upload failed: ${msg}`);
  }
}

/**
 * Mirrors `gatewayOptions()` in src/ee/ai/gateway.ts. `providerOptions`
 * goes directly on the body for the Node client — not wrapped in `extra_body`,
 * which is a Python-SDK-only convention. See the comment on `gatewayOptions`.
 */
const GATEWAY_OPTIONS: object = {
  providerOptions: {
    gateway: { zeroDataRetention: true, disallowPromptTraining: true },
  },
};

/**
 * Connectivity probe against the Vercel AI Gateway — the only model endpoint
 * this application talks to.
 *
 * Deliberately not provider-switched. An earlier version branched on the
 * `aiProvider` setting and constructed direct OpenAI / Anthropic / Gemini /
 * Fireworks clients, which meant a settings value could make this route reach a
 * vendor no other code path uses, without the gateway's retention and training
 * constraints. It only ever sent "Say OK", but a live credential path to a
 * vendor we otherwise do not use is not something we want to have to explain.
 *
 * The probe carries the same `zeroDataRetention` / `disallowPromptTraining`
 * constraints as production traffic, so a successful test proves the gateway
 * can satisfy them for the configured models — which is the thing worth
 * testing.
 */
async function callModel(
  model: string,
  cred: GatewayCredential | null,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (!cred) return { ok: false, message: "AI isn't set up: no API key, and the Vercel connection isn't switched on" };
    const client = new OpenAI({
      apiKey: cred.token,
      baseURL: "https://ai-gateway.vercel.sh/v1",
      ...(cred.method === "oidc" ? { defaultHeaders: { "ai-gateway-auth-method": "oidc" } } : {}),
    });
    const response = await client.chat.completions.create({
      model,
      max_tokens: 10,
      messages: [{ role: "user", content: "Say OK" }],
      ...GATEWAY_OPTIONS,
    });
    const reply = response.choices[0]?.message?.content ?? "";
    return { ok: true, message: `${model}: "${reply.slice(0, 40)}"` };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("API key") || msg.includes("api_key") || msg.includes("Unauthorized") || msg.includes("401")) {
      return { ok: false, message: `${model}: authentication failed` };
    }
    if (msg.includes("model") && (msg.includes("not found") || msg.includes("does not exist"))) {
      return { ok: false, message: `${model}: model not found` };
    }
    if (msg.includes("quota") || msg.includes("429")) {
      return { ok: false, message: `${model}: rate limit or quota exceeded` };
    }
    return { ok: false, message: `${model}: ${msg.slice(0, 120)}` };
  }
}

async function testAI(_tenantId: string | null) {
  const [cred, modelOverride, modelLiteOverride] = await Promise.all([
    resolveGatewayCredential(),
    getPlatformSetting("aiModel"),
    getPlatformSetting("aiModelLite"),
  ]);

  // No provider lookup: the gateway is the only endpoint, so the stored
  // `aiProvider` value cannot redirect this test anywhere else.
  const defaults = AI_PROVIDER_DEFAULTS.vercel;
  const model = modelOverride || defaults.model;
  const modelLite = modelLiteOverride || defaults.modelLite;

  const [mainResult, liteResult] = await Promise.all([
    callModel(model, cred),
    callModel(modelLite, cred),
  ]);

  const allOk = mainResult.ok && liteResult.ok;
  const message = `Standard — ${mainResult.message} | Lite — ${liteResult.message}`;

  return NextResponse.json({ ok: allOk, message });
}
