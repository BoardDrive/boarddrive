import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getPlatformSettings, getTenantSettings } from "@/lib/settings";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { getDeploymentMode } from "@/lib/deployment";
import { proEnabled } from "@/lib/config";
import { getPublicArchiveMode, getReleasedMeetingArchiveMode } from "@/lib/db/queries";
import { getFreeReleasedMeeting, getFreeReleasedMeetingId } from "@/lib/plan-limits";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getToolsVisibilityWithStates } from "@/lib/tools-config";
import { getAttachmentConsentMode } from "@/lib/ai-settings";
import { driveCredentialAvailable } from "@/lib/google/drive-credential";
import { getFileWritesTo } from "@/lib/storage/writes-to";
import { tenantHostedStorageAvailable } from "@/lib/storage/tenant-store";
import { getMcpConfig } from "@/lib/mcp/config";
import { canUseMcpConnector } from "@/lib/permissions";
import { auth } from "@/lib/auth";
import { warmHead } from "@/lib/warm-head";

// Answers <ReturnWarmup />'s warm-up without running GET (src/lib/warm-head.ts).
export const HEAD = warmHead;

// GET /api/config/public — browser-side config for authenticated members (Picker keys, feature flags).
export async function GET() {
  const authResult = await requireAuth();
  if ("response" in authResult) return authResult.response;

  let tenantId: string | null = null;
  try {
    tenantId = await getTenantId();
  } catch {
    // No tenant context (e.g. platform-level pages) — use global settings
  }
  const plan = await getTenantPlan();

  const [
    platformKeys,
    hasDriveCredential,
    tenantKeys,
    attachmentConsentMode,
    // Both halves from ONE capability resolve. `toolsConfig` is the legacy flat
    // booleans; `features` is the per-capability state client components read
    // from the registry instead of re-deriving plan + toggle at each call site:
    //   enabled — render the control normally
    //   locked  — render it disabled with a Pro badge
    //   neither — the district switched it off; render nothing
    // These were two separate `resolveFeatureStates` passes in this handler,
    // the second one buying nothing the first had not already resolved.
    { tools: toolsConfig, states: features },
  ] = await Promise.all([
    // One control-DB read for the Picker keys and the feature-request switch.
    getPlatformSettings(["googlePickerApiKey", "googleAppId", "featureRequestCallsEnabled"]),
    // Not the platform key directly: a district on its own service account has
    // no platform key involved and would otherwise look unconfigured here,
    // silently hiding its upload UI.
    driveCredentialAvailable(tenantId),
    // Likewise one tenant read for both keys.
    tenantId
      ? getTenantSettings(["driveRootFolderId", "aiAttachmentSummaryEnabled", "videoRecordingLink"], tenantId)
      : getPlatformSettings(["driveRootFolderId"]),
    getAttachmentConsentMode(tenantId),
    // The email is only read by the two beta tester allowlists (command
    // panel, phone briefing); every other flag this returns is district-wide.
    getToolsVisibilityWithStates(tenantId, plan, authResult.user.email),
  ]);

  const googlePickerApiKey = platformKeys.googlePickerApiKey;
  const googleAppId = platformKeys.googleAppId;
  const aiAttachmentRaw = tenantId ? tenantKeys.aiAttachmentSummaryEnabled : null;

  const googleDriveFolderId =
    tenantKeys.driveRootFolderId || null;
  const googleDriveConfigured = !!(hasDriveCredential && googleDriveFolderId);
  const fileWritesTo = tenantId ? await getFileWritesTo(tenantId) : "hosted";

  // Archive visibility and FREE's release, read together rather than one
  // after another (only FREE pays for the release reads).
  const isFree = !!tenantId && plan === "FREE";
  const [freeReleased, releasedMeetingArchiveMode, publicArchiveMode] = await Promise.all([
    isFree
      ? getTenantDb()
          .then(async (db) => ({
            id: await getFreeReleasedMeetingId(db),
            meeting: await getFreeReleasedMeeting(db),
          }))
          .catch(() => ({ id: null, meeting: null }))
      : Promise.resolve({ id: null, meeting: null }),
    isFree ? getReleasedMeetingArchiveMode().catch(() => "hidden" as const) : Promise.resolve(null),
    tenantId
      ? getPublicArchiveMode().catch((err) => {
          console.error("[/api/config/public] archive mode read failed, reporting hidden:", err);
          return "hidden" as const;
        })
      : Promise.resolve("hidden" as const),
  ]);

  return NextResponse.json(
    {
      googlePickerApiKey: googlePickerApiKey ?? null,
      googleAppId: googleAppId ?? null,
      googleDriveConfigured,
      tenantId,
      fileWritesTo,
      hostedStorageConfigured: tenantId ? await tenantHostedStorageAvailable(tenantId) : false,
      deploymentMode: getDeploymentMode(),
      proEnabled: proEnabled(plan),
      aiAttachmentSummaryEnabled: aiAttachmentRaw === "true",
      // toolsConfig includes aiEnabled + per-tool flags. Consent mode is separate:
      // resolveAiConsent re-derives it server-side and does not trust this value.
      ...toolsConfig,
      features,
      freeReleasedMeetingId: freeReleased.id,
      freeReleasedMeeting: freeReleased.meeting,
      releasedMeetingArchiveMode,
      publicArchiveMode,
      // The AI assistant connector (services/mcp-server): a deployment-wide
      // platform switch, offered only to the roles that may hold a token.
      mcpConnectorEnabled:
        !!tenantId && canUseMcpConnector(authResult.user.role) && !!(await getMcpConfig()),
      // Feature-request calls (src/ee/voice/feature-request.ts): a platform
      // switch, offered to a district's own superusers — not while
      // impersonating, since the call would ring the real person's phone.
      featureRequestCallEnabled:
        !!tenantId &&
        authResult.user.role === "SUPERUSER" &&
        platformKeys.featureRequestCallsEnabled === "true" &&
        !(await auth())?.user?.impersonator,
      attachmentConsentMode,
      videoRecordingLink: tenantId ? tenantKeys.videoRecordingLink || null : null,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
