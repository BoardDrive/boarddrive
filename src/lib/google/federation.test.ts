import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  federationConfig,
  federationConfigured,
  platformFederationConfigured,
  federatedPrincipalSet,
  federatedAuth,
  federatedAuthClient,
  clearFederationCache,
} from "./federation";

/**
 * Keyless Google credentials, and the two things that must never drift.
 *
 * **Inert until fully configured.** A half-set pool (two of three env vars, a
 * pool with no service account to impersonate) has to read as "not configured",
 * because every caller in ./credentials.ts uses that answer to decide whether to
 * federate or fall back to a stored key. A config that reads as configured but
 * cannot mint a token would take Drive down on a deployment that had a working
 * key all along.
 *
 * **The principalSet is a security boundary, not a string.** It is what GCP IAM
 * bindings name, and it pins `attribute.environment` — which is what stops a
 * preview deployment, sharing the production control DB, from authenticating as
 * a district's Drive account. A silent change in its shape would grant a
 * binding nobody meant to grant.
 */

const ENV_KEYS = [
  "GCP_WORKLOAD_IDENTITY_PROJECT_NUMBER",
  "GCP_WORKLOAD_IDENTITY_POOL_ID",
  "GCP_WORKLOAD_IDENTITY_PROVIDER_ID",
  "GCP_PLATFORM_SERVICE_ACCOUNT_EMAIL",
] as const;

const saved: Record<string, string | undefined> = {};

function configure(overrides: Partial<Record<(typeof ENV_KEYS)[number], string>> = {}) {
  const full = {
    GCP_WORKLOAD_IDENTITY_PROJECT_NUMBER: "123456789",
    GCP_WORKLOAD_IDENTITY_POOL_ID: "vercel",
    GCP_WORKLOAD_IDENTITY_PROVIDER_ID: "vercel-oidc",
    GCP_PLATFORM_SERVICE_ACCOUNT_EMAIL: "platform@boarddrive-123.iam.gserviceaccount.com",
    ...overrides,
  };
  for (const key of ENV_KEYS) {
    if (full[key]) process.env[key] = full[key];
    else delete process.env[key];
  }
}

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  clearFederationCache();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  clearFederationCache();
});

describe("federationConfig", () => {
  it("reads a complete pool configuration", () => {
    configure();
    expect(federationConfig()).toEqual({
      projectNumber: "123456789",
      poolId: "vercel",
      providerId: "vercel-oidc",
    });
    expect(federationConfigured()).toBe(true);
  });

  it("is unconfigured when any one of the three is missing", () => {
    for (const key of ENV_KEYS.slice(0, 3)) {
      configure({ [key]: "" });
      expect(federationConfigured(), `missing ${key}`).toBe(false);
    }
  });

  it("treats whitespace as unset", () => {
    // A blank env var in a Vercel project reads as "   " often enough that
    // trimming is the difference between falling back to the key path and
    // building an audience with a hole in it.
    configure({ GCP_WORKLOAD_IDENTITY_POOL_ID: "   " });
    expect(federationConfigured()).toBe(false);
  });

  it("is not enough for PLATFORM work without an account to impersonate", () => {
    configure({ GCP_PLATFORM_SERVICE_ACCOUNT_EMAIL: "" });
    expect(federationConfigured()).toBe(true);
    expect(platformFederationConfigured()).toBe(false);
  });
});

describe("federatedPrincipalSet", () => {
  it("pins the environment attribute", () => {
    configure();
    expect(federatedPrincipalSet()).toBe(
      "principalSet://iam.googleapis.com/projects/123456789" +
        "/locations/global/workloadIdentityPools/vercel/attribute.environment/production"
    );
  });

  it("defaults to production rather than to everything", () => {
    // The failure mode of a wrong default here is a binding that also lets
    // preview deployments impersonate the account — the exact exposure this
    // work exists to close, restored silently.
    configure();
    expect(federatedPrincipalSet()).toContain("/attribute.environment/production");
    expect(federatedPrincipalSet("preview")).toContain("/attribute.environment/preview");
  });

  it("is null when federation is not configured", () => {
    configure({ GCP_WORKLOAD_IDENTITY_POOL_ID: "" });
    expect(federatedPrincipalSet()).toBeNull();
  });
});

describe("federatedAuth", () => {
  it("refuses to build a client when the pool is not configured", () => {
    configure({ GCP_WORKLOAD_IDENTITY_PROVIDER_ID: "" });
    expect(() => federatedAuth("sa@example.iam.gserviceaccount.com", ["scope"])).toThrow(
      /not configured/
    );
  });

  it("refuses to impersonate nobody", () => {
    configure();
    expect(() => federatedAuth("", ["scope"])).toThrow(/no service account/);
  });

  it("reuses one client per account and scope set", () => {
    // Each fresh client means another STS exchange on first use. Caching is
    // what keeps that to once an hour rather than once a Drive call.
    configure();
    const a = federatedAuth("one@example.iam.gserviceaccount.com", ["drive"]);
    const b = federatedAuth("one@example.iam.gserviceaccount.com", ["drive"]);
    expect(a).toBe(b);
  });

  it("does not share a client between accounts or scopes", () => {
    configure();
    const drive = federatedAuth("one@example.iam.gserviceaccount.com", ["drive"]);
    const other = federatedAuth("two@example.iam.gserviceaccount.com", ["drive"]);
    const wider = federatedAuth("one@example.iam.gserviceaccount.com", ["cloud-platform"]);
    expect(drive).not.toBe(other);
    expect(drive).not.toBe(wider);
  });

  it("drops cached clients when the cache is cleared", () => {
    // clearAuthCache() calls this: a district whose service account address
    // changed must not keep authenticating as the old one.
    configure();
    const before = federatedAuthClient("one@example.iam.gserviceaccount.com", ["drive"]);
    clearFederationCache();
    const after = federatedAuthClient("one@example.iam.gserviceaccount.com", ["drive"]);
    expect(before).not.toBe(after);
  });
});
