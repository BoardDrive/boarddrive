/**
 * Domain-wide delegation without a private key.
 *
 * DWD normally means signing a JWT locally with a service account's key and
 * setting `sub` to the Workspace user to impersonate — which is exactly what
 * `googleAuth.JWT({ subject })` does in ./credentials.ts, and exactly what a
 * keyless deployment cannot do. There is no `subject` option on a federated
 * client either: googleapis/google-auth-library-nodejs#1509 asks for one and is
 * still open.
 *
 * So the assertion is built here and signed by Google instead of by us:
 *
 *   1. federate as the PRINCIPAL — no impersonation (`federatedPrincipalAccessToken`)
 *   2. `iamcredentials …:signJwt` signs the DWD assertion with the account's
 *      GOOGLE-MANAGED key, which we never see
 *   3. exchange the signed assertion at the OAuth token endpoint for an access
 *      token carrying the Workspace admin's authority
 *
 * Step 1 is deliberately NOT `federatedAccessToken` (which impersonates the
 * platform SA before returning a token). Confirmed against real GCP: doing
 * that and using the resulting token to call `signJwt` on that same account
 * fails with `PERMISSION_DENIED: iam.serviceAccounts.signJwt`, because the
 * caller IAM sees is the impersonated SERVICE ACCOUNT — asking "does this
 * account hold serviceAccountTokenCreator on ITSELF" — not the federated
 * PRINCIPAL, which is what actually holds the grant (see `federation.ts`'s
 * `federatedPrincipalAccessToken` doc comment for the full explanation).
 *
 * This is the one part of the federation work that is hand-rolled plumbing
 * rather than a client swap, and it needs one extra IAM grant that nothing else
 * here does: `roles/iam.serviceAccountTokenCreator` ON THE PLATFORM SERVICE
 * ACCOUNT, granted TO the federated principalSet, in addition to
 * `roles/iam.workloadIdentityUser`. Without it every call fails at step 2 with
 * a 403 and Workspace group provisioning degrades exactly as it does today when
 * DWD is unconfigured — non-fatal, logged, districts get the raw
 * `*.iam.gserviceaccount.com` share address instead of a group.
 */
import { auth as googleAuth } from "@googleapis/drive";
import { federatedPrincipalAccessToken } from "./federation";

const TAG = "[workspace-dwd]";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CLOUD_PLATFORM = ["https://www.googleapis.com/auth/cloud-platform"];

/** An access token minted this way cannot be refreshed — it is re-minted. */
const SKEW_MS = 60_000;

export type GoogleOAuthClient = InstanceType<typeof googleAuth.OAuth2>;

let cached: { client: GoogleOAuthClient; key: string; expiresAt: number } | null = null;

export function clearWorkspaceDwdCache(): void {
  cached = null;
}

async function signAssertion(
  serviceAccountEmail: string,
  accessToken: string,
  payload: Record<string, unknown>
): Promise<string> {
  const res = await fetch(
    `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/` +
      `${encodeURIComponent(serviceAccountEmail)}:signJwt`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      // The API takes the claims as a JSON *string*, not as an object.
      body: JSON.stringify({ payload: JSON.stringify(payload) }),
    }
  );
  if (!res.ok) {
    throw new Error(
      `${TAG} signJwt failed (${res.status}) — the federated principal likely lacks ` +
        `roles/iam.serviceAccountTokenCreator on ${serviceAccountEmail}: ${await res.text()}`
    );
  }
  const body = (await res.json()) as { signedJwt?: string };
  if (!body.signedJwt) throw new Error(`${TAG} signJwt returned no assertion`);
  return body.signedJwt;
}

async function exchangeAssertion(
  assertion: string
): Promise<{ accessToken: string; expiresInSeconds: number }> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  if (!res.ok) {
    throw new Error(
      `${TAG} assertion exchange failed (${res.status}) — check that domain-wide ` +
        `delegation is granted to this account's client id for the requested scopes: ${await res.text()}`
    );
  }
  const body = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new Error(`${TAG} token endpoint returned no access token`);
  return { accessToken: body.access_token, expiresInSeconds: body.expires_in ?? 3600 };
}

/**
 * An OAuth2 client acting as `subject` (a Workspace super-admin), built without
 * touching key material.
 *
 * Re-minted rather than refreshed: a `jwt-bearer` exchange yields no refresh
 * token, so the cache holds the expiry and builds a new client just before the
 * old one lapses. Callers must therefore call this per use — `adminClients()`
 * in ./workspace-groups.ts already does.
 */
export async function federatedWorkspaceAdminAuth(
  serviceAccountEmail: string,
  subject: string,
  scopes: string[]
): Promise<GoogleOAuthClient> {
  const key = `${serviceAccountEmail}|${subject}|${scopes.join(",")}`;
  const now = Date.now();
  if (cached && cached.key === key && cached.expiresAt - SKEW_MS > now) return cached.client;

  // The bare federated-principal token, not an impersonated one — see the
  // module doc comment for why this distinction is load-bearing here.
  const accessToken = await federatedPrincipalAccessToken(CLOUD_PLATFORM);

  const issuedAt = Math.floor(now / 1000);
  const assertion = await signAssertion(serviceAccountEmail, accessToken, {
    iss: serviceAccountEmail,
    sub: subject,
    scope: scopes.join(" "),
    aud: TOKEN_URL,
    iat: issuedAt,
    exp: issuedAt + 3600,
  });

  const { accessToken: delegated, expiresInSeconds } = await exchangeAssertion(assertion);

  const client = new googleAuth.OAuth2();
  client.setCredentials({
    access_token: delegated,
    expiry_date: now + expiresInSeconds * 1000,
  });

  cached = { client, key, expiresAt: now + expiresInSeconds * 1000 };
  return client;
}
