import { auth as googleAuth } from "@googleapis/drive";
import { getPlatformSetting } from "@/lib/settings";
import { platformFetch } from "./gaxios-fetch";
import type { DriveCredential } from "./drive-credential";
import { getServiceAccountCredential } from "./tenant-service-account";
import {
  federatedAuth,
  platformFederationConfigured,
  platformServiceAccountEmail,
  clearFederationCache,
} from "./federation";
import {
  federatedWorkspaceAdminAuth,
  clearWorkspaceDwdCache,
  type GoogleOAuthClient,
} from "./workspace-dwd";

const DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive"];
/** Exported for `src/ee/ai/tts.ts`, which builds its own gax client. */
export const CLOUD_PLATFORM_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"];

const WORKSPACE_ADMIN_SCOPES = [
  "https://www.googleapis.com/auth/admin.directory.group",
  "https://www.googleapis.com/auth/admin.directory.group.member",
  "https://www.googleapis.com/auth/apps.groups.settings",
];

/**
 * `GoogleAuth` does not use the `fetchImplementation` passed to an API client —
 * it builds its own gaxios transporter for the token exchange, which would drop
 * back to node-fetch and break any render that triggers a token refresh. This
 * is the same fix as `platformFetch`, applied one layer down; `transporterOptions`
 * reaches the client GoogleAuth constructs (see AuthClient's constructor).
 */
const AUTH_CLIENT_OPTIONS = {
  transporterOptions: { fetchImplementation: platformFetch },
} as const;

/**
 * The `GoogleAuth` instance type, derived from the `AuthPlus` singleton the
 * per-API packages ship rather than imported from `google-auth-library`
 * directly. `@googleapis/*` pins its own copy of that library, so naming it as
 * a separate direct dependency risks two versions whose `GoogleAuth` types are
 * structurally identical but nominally incompatible.
 */
export type GoogleAuthClient = InstanceType<typeof googleAuth.GoogleAuth>;

/** Domain-wide-delegation JWT from the same AuthPlus as Drive/IAM. */
export type GoogleJwtClient = InstanceType<typeof googleAuth.JWT>;

type AuthCache<T = GoogleAuthClient> = { auth: T; key: string };

let driveCache: AuthCache | null = null;
let cloudPlatformCache: AuthCache | null = null;

let workspaceAdminCache: AuthCache<GoogleJwtClient> | null = null;

export function clearAuthCache(): void {
  driveCache = null;
  cloudPlatformCache = null;
  workspaceAdminCache = null;
  // Per-tenant clients too: settings saves call this to make a rotated key take
  // effect, and leaving these behind would keep serving the old credential.
  tenantDriveCache.clear();
  // Federated clients hold no key material, but they do pin a service account
  // address — a district whose account is replaced needs the old one dropped.
  clearFederationCache();
  clearWorkspaceDwdCache();
}

// Vercel/Railway may store the service account key with literal newlines in the
// private_key field, so we fall back to newline replacement if the initial
// parse fails.
function parseKey(keyJson: string): Record<string, unknown> {
  try {
    return JSON.parse(keyJson);
  } catch {
    return JSON.parse(keyJson.replace(/(\r\n|\r|\n)/g, "\\n"));
  }
}

/**
 * Federation vs a stored key, decided once for every helper in this file.
 *
 * Configured deployments federate and **never fall back to a stored key.** A
 * failed exchange is an error, because the stored key is the credential this
 * work exists to retire and a silent fallback would quietly restore the reach
 * federation just removed — the same argument `getDriveAuthFor` already makes
 * about not falling back to the platform account. Unconfigured deployments
 * (local dev, self-hosted, anything not on Vercel) never enter this path at
 * all. See docs/vercel-oidc-google-plan.md §4.5.
 */
export async function getServiceAccountAuth(): Promise<GoogleAuthClient | null> {
  if (platformFederationConfigured()) {
    return federatedAuth(platformServiceAccountEmail()!, DRIVE_SCOPES);
  }

  const keyJson = await getPlatformSetting("googleServiceAccountKey");
  if (!keyJson) return null;
  if (driveCache && driveCache.key === keyJson) return driveCache.auth;

  const auth = new googleAuth.GoogleAuth({
    credentials: parseKey(keyJson),
    scopes: DRIVE_SCOPES,
    clientOptions: AUTH_CLIENT_OPTIONS,
  });
  driveCache = { auth, key: keyJson };
  return auth;
}

/**
 * Per-tenant Drive auth, cached by tenant.
 *
 * Keyed on the key material as well as the tenant so rotating a district's key
 * takes effect immediately instead of at process restart — same reason the
 * platform cache above compares `key`.
 */
const tenantDriveCache = new Map<string, AuthCache>();

/**
 * Resolve a `DriveCredential` to Drive-scoped auth.
 *
 * The single place that decides which key a Drive call runs under.
 *
 * A tenant whose key has gone missing throws rather than falling back to the
 * platform account. The fallback belongs in `credentialForTenant`, which
 * decides *before* the call whether this district is on its own credential; by
 * the time we are here the decision is made, and silently substituting a
 * different identity would mask a broken district setup while still reading
 * through the credential this work exists to retire.
 */
export async function getDriveAuthFor(
  cred: DriveCredential
): Promise<GoogleAuthClient | null> {
  if (cred.kind === "platform") return getServiceAccountAuth();

  const stored = await getServiceAccountCredential(cred.tenantId);
  if (!stored) {
    throw new Error(
      `Tenant ${cred.tenantId} has no Drive service account — it should not have resolved to a tenant credential`
    );
  }

  // Federation is decided per DISTRICT, by what is stored, not by whether this
  // deployment could federate. That is what lets the fleet convert one district
  // at a time: a district still on a key keeps using it until its binding is
  // granted and its record flipped (scripts/backfill-drive-federation.ts),
  // exactly as the platform→tenant credential switch converted one at a time.
  if (stored.mode === "federated") {
    return federatedAuth(stored.clientEmail, DRIVE_SCOPES);
  }

  const cached = tenantDriveCache.get(cred.tenantId);
  if (cached && cached.key === stored.keyJson) return cached.auth;

  const auth = new googleAuth.GoogleAuth({
    credentials: parseKey(stored.keyJson),
    scopes: DRIVE_SCOPES,
    clientOptions: AUTH_CLIENT_OPTIONS,
  });
  tenantDriveCache.set(cred.tenantId, { auth, key: stored.keyJson });
  return auth;
}

export async function getCloudPlatformAuth(): Promise<GoogleAuthClient | null> {
  if (platformFederationConfigured()) {
    return federatedAuth(platformServiceAccountEmail()!, CLOUD_PLATFORM_SCOPES);
  }

  const keyJson = await getPlatformSetting("googleServiceAccountKey");
  if (!keyJson) return null;
  if (cloudPlatformCache && cloudPlatformCache.key === keyJson) return cloudPlatformCache.auth;

  const auth = new googleAuth.GoogleAuth({
    credentials: parseKey(keyJson),
    scopes: CLOUD_PLATFORM_SCOPES,
    clientOptions: AUTH_CLIENT_OPTIONS,
  });
  cloudPlatformCache = { auth, key: keyJson };
  return auth;
}

/**
 * JWT impersonation of a Workspace super-admin for Directory / Groups Settings.
 * Requires domain-wide delegation on the platform service account.
 *
 * Federated deployments cannot sign the assertion themselves — see
 * ./workspace-dwd.ts, which has Google sign it instead. The two paths return
 * different client classes (JWT vs OAuth2); both satisfy the `auth` option on
 * `@googleapis/admin` and `@googleapis/groupssettings`, which is all any caller
 * does with the result.
 */
export async function getWorkspaceAdminAuth(): Promise<
  GoogleJwtClient | GoogleOAuthClient | null
> {
  const adminEmail = process.env.GOOGLE_WORKSPACE_ADMIN_EMAIL?.trim();
  const domain = process.env.DRIVE_SHARE_EMAIL_DOMAIN?.trim();
  if (!adminEmail || !domain) return null;

  if (platformFederationConfigured()) {
    return federatedWorkspaceAdminAuth(
      platformServiceAccountEmail()!,
      adminEmail,
      WORKSPACE_ADMIN_SCOPES
    );
  }

  const keyJson = await getPlatformSetting("googleServiceAccountKey");
  if (!keyJson) return null;

  const cacheKey = `${keyJson}:${adminEmail}`;
  if (workspaceAdminCache && workspaceAdminCache.key === cacheKey) {
    return workspaceAdminCache.auth;
  }

  const credentials = parseKey(keyJson);
  const clientEmail = credentials.client_email;
  const privateKey = credentials.private_key;
  if (typeof clientEmail !== "string" || typeof privateKey !== "string") return null;

  const auth = new googleAuth.JWT({
    email: clientEmail,
    key: privateKey,
    scopes: WORKSPACE_ADMIN_SCOPES,
    subject: adminEmail,
    transporterOptions: { fetchImplementation: platformFetch },
  });

  workspaceAdminCache = { auth, key: cacheKey };
  return auth;
}
