/**
 * Google credentials minted from this deployment's own identity, not from a
 * stored private key.
 *
 * Vercel signs an OIDC token per function invocation; Google's Workload
 * Identity Federation exchanges it at STS and impersonates a named service
 * account, handing back an ordinary OAuth access token that expires in an hour.
 * Nothing is stored, so nothing can leak from `platform_settings` or
 * `tenants.drive_service_account`. See docs/vercel-oidc-google-plan.md.
 *
 * The point that is easy to miss: the largest win is not key hygiene, it is the
 * attribute condition on the GCP provider. The control DB is shared across
 * every deploy of every branch (CLAUDE.md), so today a preview deployment can
 * read a credential that is a Content Manager on every district's Shared Drive.
 * A provider pinned to `assertion.environment == 'production'` makes a preview
 * deployment's token unexchangeable — the exposure closes before any Drive call
 * exists, rather than being closed by convention.
 *
 * **This module is inert until configured.** With no pool env vars set,
 * `federationConfigured()` is false and every caller stays on the key path it
 * uses today. That is what keeps local dev and self-hosted (non-Vercel)
 * deployments working, and it is why this can ship before the GCP side exists.
 */
import { auth as googleAuth } from "@googleapis/drive";
import { getVercelOidcToken } from "@vercel/oidc";
import { platformFetch } from "./gaxios-fetch";
import type { GoogleAuthClient } from "./credentials";

const TAG = "[google-federation]";

import {
  audienceFor,
  federationConfig,
  federationConfigured,
  platformServiceAccountEmail,
  platformFederationConfigured,
  federatedPrincipalSet,
  type FederationConfig,
} from "./federation-config";

export {
  federationConfig,
  federationConfigured,
  platformServiceAccountEmail,
  platformFederationConfigured,
  federatedPrincipalSet,
  type FederationConfig,
};

/**
 * Clients are cached per (service account, scopes) — the token exchange is two
 * round trips (STS, then generateAccessToken) and the client caches the
 * resulting access token for its lifetime.
 *
 * There is no key material to compare here, which is the one place this is
 * simpler than the key path: `credentials.ts` re-reads and decrypts a district's
 * key on every Drive call purely to notice a rotation. Federation has nothing to
 * rotate, so `clearFederationCache()` exists only for the case where a district's
 * service account address itself changes.
 */
const clientCache = new Map<string, GoogleAuthClient>();
const rawClientCache = new Map<string, FederatedClient>();
const principalClientCache = new Map<string, FederatedClient>();

/** The impersonating client itself, for callers that cannot take a `GoogleAuth`. */
export type FederatedClient = InstanceType<typeof googleAuth.IdentityPoolClient>;

export function clearFederationCache(): void {
  clientCache.clear();
  rawClientCache.clear();
  principalClientCache.clear();
}

/**
 * Fetch the invocation's OIDC token.
 *
 * **This has to happen inside a request.** `getVercelOidcToken()` reads
 * `x-vercel-oidc-token` from the request context (falling back to
 * `VERCEL_OIDC_TOKEN` for `vercel dev`), so a token refresh that lands outside
 * one — background work after a response, a build step — throws here rather
 * than silently authenticating as something else. The client above caches an
 * access token for ~1h, so this runs on the first Google call of an isolate and
 * then roughly hourly, which is exactly the window where a long-running
 * `waitUntil` job could be unlucky.
 *
 * Verifying that (Phase 0 in the plan doc) is the single most load-bearing
 * unknown in this design. The failure is loud and self-describing on purpose.
 */
async function subjectToken(): Promise<string> {
  try {
    return await getVercelOidcToken();
  } catch (err) {
    throw new Error(
      `${TAG} no Vercel OIDC token available — federation must run inside a request ` +
        `(x-vercel-oidc-token) or with VERCEL_OIDC_TOKEN set. Cause: ${
          err instanceof Error ? err.message : String(err)
        }`
    );
  }
}

/**
 * Drive/cloud-platform auth that impersonates `serviceAccountEmail` with no key.
 *
 * Returned as a `GoogleAuth` wrapper rather than the bare client so callers keep
 * the exact type they have today — every `@googleapis/*` client and every
 * `auth.getAccessToken()` in the codebase is unchanged.
 *
 * Throws when federation is not configured. Callers decide whether to federate
 * BEFORE calling this; a fallback to a stored key belongs in that decision, not
 * here, for the same reason `getDriveAuthFor` refuses to fall back to the
 * platform account: silently substituting a different identity would mask a
 * broken configuration while still reading through the credential this work
 * exists to retire.
 */
export function federatedAuth(
  serviceAccountEmail: string,
  scopes: string[]
): GoogleAuthClient {
  const cacheKey = `${serviceAccountEmail}|${scopes.join(",")}`;
  const cached = clientCache.get(cacheKey);
  if (cached) return cached;

  const wrapped = new googleAuth.GoogleAuth({
    authClient: federatedAuthClient(serviceAccountEmail, scopes),
    scopes,
  });
  clientCache.set(cacheKey, wrapped);
  return wrapped;
}

/**
 * The bare impersonating client.
 *
 * `@google-cloud/*` clients (gax) take an `authClient`, not a `GoogleAuth`, so
 * TTS needs this one; everything built on `@googleapis/*` takes the wrapper
 * above, which is also the type every existing caller already holds.
 */
export function federatedAuthClient(
  serviceAccountEmail: string,
  scopes: string[]
): FederatedClient {
  const cfg = federationConfig();
  if (!cfg) {
    throw new Error(
      `${TAG} not configured — set GCP_WORKLOAD_IDENTITY_PROJECT_NUMBER, ` +
        `GCP_WORKLOAD_IDENTITY_POOL_ID and GCP_WORKLOAD_IDENTITY_PROVIDER_ID`
    );
  }
  if (!serviceAccountEmail) {
    throw new Error(`${TAG} no service account to impersonate`);
  }

  const cacheKey = `${serviceAccountEmail}|${scopes.join(",")}`;
  const cached = rawClientCache.get(cacheKey);
  if (cached) return cached;

  const client = new googleAuth.IdentityPoolClient({
    type: "external_account",
    audience: audienceFor(cfg),
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    token_url: "https://sts.googleapis.com/v1/token",
    service_account_impersonation_url:
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/` +
      `${serviceAccountEmail}:generateAccessToken`,
    subject_token_supplier: { getSubjectToken: subjectToken },
    scopes,
    // Same reason as AUTH_CLIENT_OPTIONS in ./credentials.ts — gaxios would
    // otherwise reach for node-fetch and break the token exchange mid-render.
    transporterOptions: { fetchImplementation: platformFetch },
  });

  adoptTransporter(client);
  rawClientCache.set(cacheKey, client);
  return client;
}

/**
 * Force the STS token exchange onto `platformFetch` too.
 *
 * `transporterOptions` above reaches the client's own transporter but NOT the
 * one that performs the exchange: `BaseExternalAccountClient` constructs
 * `new StsCredentials({ tokenExchangeEndpoint, clientAuthentication })` with no
 * transporter, so StsCredentials builds a default Gaxios — and gaxios resolves
 * its default fetch to `node-fetch` on the server. Every token exchange would
 * therefore run through exactly the library `./gaxios-fetch.ts` exists to keep
 * out of a Next render ("ArrayBuffer is not detachable", "failed to pipe
 * response"), and it would do it on the first Google call of every isolate.
 *
 * Verified empirically against google-auth-library 10.9.1, not inferred:
 * `client.stsCredential.transporter !== client.transporter`, and a
 * fetchImplementation passed at construction is never invoked for the exchange.
 * There is no supported option to inject it, hence the reach-in.
 *
 * `federation-exchange.test.ts` asserts the exchange actually goes through our
 * fetch, so if a library upgrade renames this internal the test fails rather
 * than silently restoring node-fetch.
 */
function adoptTransporter(client: FederatedClient): void {
  const internals = client as unknown as {
    transporter?: unknown;
    stsCredential?: { transporter?: unknown };
  };
  if (internals.stsCredential && internals.transporter) {
    internals.stsCredential.transporter = internals.transporter;
  }
}

/**
 * The federated principal's OWN token — no service account impersonation.
 *
 * Exists for exactly one caller: domain-wide delegation's `signJwt` call in
 * ./workspace-dwd.ts. `roles/iam.serviceAccountTokenCreator` for that flow is
 * granted to the PRINCIPAL (`principalSet://...`), not to the platform service
 * account acting on its own behalf — so the `signJwt` request has to be made
 * AS the principal.
 *
 * `federatedAuthClient()`/`federatedAccessToken()` impersonate first
 * (`service_account_impersonation_url`), so a call built from their token
 * authenticates as the SERVICE ACCOUNT to any API it then calls — including a
 * self-referential `signJwt` on that same account. IAM would check whether the
 * ACCOUNT holds `serviceAccountTokenCreator` on ITSELF for that call, which is
 * a different (and unwanted) grant from the one this codebase actually makes.
 * Using the bare exchange below — no `service_account_impersonation_url` — is
 * what makes the caller the principalSet, matching the grant.
 *
 * Found by testing against real GCP, not anticipated: the first cut of this
 * file called `signJwt` with an impersonated token and failed with
 * `PERMISSION_DENIED: iam.serviceAccounts.signJwt`, despite the principalSet
 * correctly holding `serviceAccountTokenCreator` on the target account — see
 * git history for the incident.
 */
function federatedPrincipalAuthClient(scopes: string[]): FederatedClient {
  const cfg = federationConfig();
  if (!cfg) {
    throw new Error(
      `${TAG} not configured — set GCP_WORKLOAD_IDENTITY_PROJECT_NUMBER, ` +
        `GCP_WORKLOAD_IDENTITY_POOL_ID and GCP_WORKLOAD_IDENTITY_PROVIDER_ID`
    );
  }

  const cacheKey = scopes.join(",");
  const cached = principalClientCache.get(cacheKey);
  if (cached) return cached;

  const client = new googleAuth.IdentityPoolClient({
    type: "external_account",
    audience: audienceFor(cfg),
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    token_url: "https://sts.googleapis.com/v1/token",
    // Deliberately no service_account_impersonation_url — see the doc comment.
    subject_token_supplier: { getSubjectToken: subjectToken },
    scopes,
    transporterOptions: { fetchImplementation: platformFetch },
  });

  adoptTransporter(client);
  principalClientCache.set(cacheKey, client);
  return client;
}

/**
 * String form of `federatedPrincipalAuthClient`, for a plain `Authorization` header.
 *
 * The bare `IdentityPoolClient`'s `getAccessToken()` returns
 * `{ token, res }` (the `AuthClient` shape), unlike the `GoogleAuth` wrapper
 * `federatedAuth()` returns elsewhere, whose `getAccessToken()` unwraps to a
 * plain string — hence the destructure here instead of a direct return.
 */
export async function federatedPrincipalAccessToken(scopes: string[]): Promise<string> {
  const { token } = await federatedPrincipalAuthClient(scopes).getAccessToken();
  if (!token) throw new Error(`${TAG} STS returned no access token for the federated principal`);
  return token;
}

/**
 * A raw access token for the impersonated account, for the two places that need
 * the string rather than a client: Document AI's REST call and the
 * domain-wide-delegation exchange in ./workspace-dwd.ts.
 */
export async function federatedAccessToken(
  serviceAccountEmail: string,
  scopes: string[]
): Promise<string> {
  const token = await federatedAuth(serviceAccountEmail, scopes).getAccessToken();
  if (!token) throw new Error(`${TAG} STS returned no access token for ${serviceAccountEmail}`);
  return token;
}
