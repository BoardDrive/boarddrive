/**
 * Mints, rotates, and deletes the Google Cloud service account a district's
 * Drive work runs under, in place of a platform admin doing any of it by hand
 * in GCP Console — or, when a district is removed, remembering to go delete it
 * there too.
 *
 * Runs under the SAME platform key already used for Drive and Document AI
 * (getCloudPlatformAuth, cloud-platform scope), reused here as the identity
 * that manages OTHER service accounts. Creation needs Service Account
 * Creator + Service Account Key Admin on the platform's own GCP project;
 * deletion needs a role that includes delete, which neither of those does
 * (Service Account Admin is the usual one). Both are one-time grants added
 * by hand in GCP Console — nothing in this codebase can grant them to
 * itself, so a deployment that hasn't done one or the other just sees that
 * half fail with a 403. Every caller treats this as non-fatal, the same as
 * any other best-effort provisioning step.
 *
 * The private key never leaves the server: it is decoded from the IAM API
 * response and handed straight to setServiceAccount() for encrypted storage
 * — the same function a platform admin's manual paste goes through — so no
 * browser ever sees the plaintext key.
 *
 * **When federation is configured there is no key at all.** The account is
 * created the same way, but instead of minting a key we grant it to this
 * deployment's federated principal (`grantFederatedAccess`) and store only the
 * address. That swaps the Service Account Key Admin grant above for
 * `roles/iam.securityAdmin` (or Service Account Admin) on the platform project,
 * which is what setIamPolicy on a service account needs.
 */
import { iam as iamApi } from "@googleapis/iam";
import { getCloudPlatformAuth, clearAuthCache } from "./credentials";
import { platformFetch } from "./gaxios-fetch";
import { getPlatformSetting, getTenantSetting } from "@/lib/settings";
import { federationConfigured, federatedPrincipalSet } from "./federation";
import {
  setServiceAccount,
  setFederatedServiceAccount,
  setShareGroupMetadata,
  getServiceAccountInfo,
  getServiceAccountKey,
  getServiceAccountInstallId,
  getShareGroupMetadata,
  markVerified,
} from "./tenant-service-account";
import { proveTenantDriveAccess, waitForTenantCredential } from "./tenant-drive-probe";
import {
  provisionTenantShareGroup,
  deleteTenantShareGroup,
  workspaceGroupsConfigured,
  shareGroupExists,
} from "./workspace-groups";

/**
 * GCP service account ids must be 6-30 characters, match
 * `[a-z]([-a-z0-9]*[a-z0-9])`, and be unique within the project. Tenant
 * slugs are 2-50 chars of `[a-z0-9-]`, so `bd-<slug>` can run long or (with a
 * 2-char slug) short of GCP's bounds — truncate and pad to fit rather than
 * fail provisioning over a naming technicality.
 */
export function accountIdFor(slug: string): string {
  let id = `bd-${slug}`.toLowerCase().slice(0, 30);
  id = id.replace(/-+$/, "");
  if (id.length < 6) id = (id + "-000000").slice(0, 6);
  return id;
}

async function iamClient() {
  const auth = await getCloudPlatformAuth();
  if (!auth) {
    throw new Error("Cloud Platform credentials are not configured (googleServiceAccountKey)");
  }
  return iamApi({ version: "v1", auth, fetchImplementation: platformFetch });
}

/**
 * Which GCP project district service accounts are created in.
 *
 * Read from the platform key's own `project_id` when there is a key, because
 * that is unambiguously the project we are authenticating into. A federated
 * deployment has no key to read, so it falls back to the `gcpProjectId` setting
 * — the same one Document AI already uses (`src/ee/ai/ocr.ts`).
 */
export async function platformProjectId(): Promise<string> {
  const keyJson = await getPlatformSetting("googleServiceAccountKey");
  if (keyJson) {
    let projectId: string;
    try {
      projectId = JSON.parse(keyJson).project_id;
    } catch {
      throw new Error("Platform service account key is not valid JSON");
    }
    if (!projectId) throw new Error("Platform service account key has no project_id");
    return projectId;
  }

  const configured = await getPlatformSetting("gcpProjectId");
  if (!configured) {
    throw new Error(
      "No GCP project configured — set gcpProjectId (GCP_PROJECT_ID) or a platform service account key"
    );
  }
  return configured;
}

/**
 * Let this deployment impersonate `accountEmail` without a key.
 *
 * Read-modify-write on the service account's own IAM policy, adding
 * `roles/iam.workloadIdentityUser` for the federated principalSet. Idempotent:
 * a member already in the binding is left alone and no write is issued, so
 * re-provisioning a slug and re-running the backfill are both safe.
 *
 * The `etag` from the read is passed back on the write, so two concurrent
 * grants cannot silently clobber each other — GCP rejects the stale one and the
 * caller sees a 409 rather than a district quietly losing its binding.
 */
export async function grantFederatedAccess(
  projectId: string,
  accountEmail: string
): Promise<{ granted: boolean }> {
  const principal = federatedPrincipalSet();
  if (!principal) {
    throw new Error("Federation is not configured — cannot grant workload identity access");
  }

  const iam = await iamClient();
  const resource = `projects/${projectId}/serviceAccounts/${accountEmail}`;
  const current = await iam.projects.serviceAccounts.getIamPolicy({ resource });
  const policy = current.data ?? {};
  const bindings = policy.bindings ?? [];

  const role = "roles/iam.workloadIdentityUser";
  const existing = bindings.find((b) => b.role === role);
  if (existing?.members?.includes(principal)) return { granted: false };

  if (existing) {
    existing.members = [...(existing.members ?? []), principal];
  } else {
    bindings.push({ role, members: [principal] });
  }

  await iam.projects.serviceAccounts.setIamPolicy({
    resource,
    requestBody: { policy: { ...policy, bindings } },
  });
  return { granted: true };
}

function statusOf(e: unknown): number | undefined {
  return (
    (e as { code?: number })?.code ?? (e as { response?: { status?: number } })?.response?.status
  );
}

/**
 * How long to keep retrying a 404 from keys.create after creating the account.
 *
 * `serviceAccounts.create` returns before the account is visible to every IAM
 * replica, so minting a key immediately afterwards can 404 with "Service
 * account ... does not exist" — for an account that very much does, and shows
 * up in GCP Console seconds later. Left unhandled this produced districts with
 * an account and no key, which then silently fall back to the shared platform
 * account: the provisioning caller logs and continues by design.
 *
 * gaxios' own retry does not cover this. Its default `statusCodesToRetry`
 * spans 5xx/429 — a 404 is normally a permanent answer, and only the fact
 * that we just created this account makes it a transient one here.
 *
 * Bounded well under the provisioning request's own budget: this runs after
 * Neon project creation and migrations, so it cannot spend a serverless
 * invocation waiting. Exhausting the window throws, landing exactly where the
 * unretried 404 landed before — a logged failure and a district on the shared
 * account — just far more rarely.
 */
const KEY_RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 6000, 6000];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Convert one district from a stored Drive service account KEY to keyless
 * workload identity federation: grant → flip → prove → roll back on failure.
 *
 * Shared by `scripts/backfill-drive-federation.ts` (the fleet-wide CLI) and
 * `POST /api/admin/tenants/[tenantId]/drive-service-account/federate` (a
 * single-district admin action, needed because `DATABASE_URL` and
 * `TENANT_DB_CRED_KEY` are Vercel "Sensitive" env vars — write-only, not
 * retrievable via `vercel env pull` — so this can only run inside the
 * deployed app, not from a local script). One implementation either way: a
 * mistake here is a district's Drive access, not a batch-vs-one-off detail.
 *
 * Ordering matches `rotateTenantServiceAccountKey`'s, for the same reason:
 * the flip happens BEFORE the proof because `proveTenantDriveAccess` runs
 * under whatever the stored record says, and rollback restores a *verified*
 * key rather than re-probing, because nothing about the district's Drive
 * changed between reading it and the flip.
 *
 * Throws — after rolling back to the working key — on a failed conversion.
 * Returns a discriminated result otherwise, including when there is nothing
 * to convert or nothing safe to convert blind.
 */
export type ConvertToFederationOutcome =
  | { outcome: "skipped"; reason: string }
  | { outcome: "converted"; clientEmail: string; proven: boolean; note?: string };

export async function convertTenantToFederation(
  projectId: string,
  tenantId: string
): Promise<ConvertToFederationOutcome> {
  const info = await getServiceAccountInfo(tenantId);
  if (!info?.clientEmail) {
    return { outcome: "skipped", reason: "no service account on record" };
  }
  if (info.federated) {
    return { outcome: "skipped", reason: `already federated (${info.clientEmail})` };
  }

  // The rollback material. Read before anything is written, because after the
  // flip this is unreachable — v2 stores no key.
  const oldKeyJson = await getServiceAccountKey(tenantId);
  if (!oldKeyJson) {
    return {
      outcome: "skipped",
      reason: "stored key could not be read, refusing to convert blind",
    };
  }
  const wasVerified = !!info.verifiedAt;

  await grantFederatedAccess(projectId, info.clientEmail);

  await setFederatedServiceAccount(tenantId, info.clientEmail, { preserveVerification: true });
  clearAuthCache();

  // Only a district that was already verified can be re-proven: proving needs
  // a Drive root folder, and an unverified district may not have one yet. An
  // unverified district converts without a probe and gets proven the normal
  // way (Test connection), exactly as it would have on a key.
  const rootFolderId = await getTenantSetting("driveRootFolderId", tenantId);
  if (!wasVerified || !rootFolderId) {
    return {
      outcome: "converted",
      clientEmail: info.clientEmail,
      proven: false,
      note: wasVerified ? "no Drive root folder set" : "was not verified before",
    };
  }

  try {
    await proveTenantDriveAccess(tenantId, rootFolderId);
    return { outcome: "converted", clientEmail: info.clientEmail, proven: true };
  } catch (err) {
    const { installId } = await setServiceAccount(tenantId, oldKeyJson);
    // Re-stamp rather than re-probe: this credential held a verifiedAt moments
    // ago and nothing about the district's Drive changed in between. Same
    // reasoning as the rollback in rotateTenantServiceAccountKey.
    await markVerified(tenantId, installId);
    clearAuthCache();
    throw err;
  }
}

/**
 * Delete every user-managed key on a district's service account.
 *
 * The last step of converting a district to federation, and deliberately NOT
 * part of the conversion itself: a deleted key cannot be un-deleted, so it runs
 * as a separate sweep once the federated path has been serving that district
 * for a while (see docs/vercel-oidc-google-plan.md §8). Reading the keys from
 * IAM rather than from our own records is what makes the lag possible — by then
 * we have thrown our copy away.
 *
 * Google-managed keys are left alone: they are what `signJwt` uses, and they
 * are not listed as USER_MANAGED anyway.
 */
export async function deleteUserManagedKeys(
  projectId: string,
  accountEmail: string
): Promise<{ deleted: number }> {
  const iam = await iamClient();
  const name = `projects/${projectId}/serviceAccounts/${accountEmail}`;
  const listed = await iam.projects.serviceAccounts.keys.list({
    name,
    keyTypes: ["USER_MANAGED"],
  });
  const keys = listed.data.keys ?? [];
  let deleted = 0;
  for (const key of keys) {
    if (!key.name) continue;
    await iam.projects.serviceAccounts.keys.delete({ name: key.name });
    deleted++;
  }
  return { deleted };
}

/**
 * Create (or reuse) a dedicated Drive service account for `tenantId` and record
 * it, either as a federated address (no key material anywhere) or — on a
 * deployment that cannot federate — by minting a key and storing it encrypted
 * via setServiceAccount, the same shape and accessor as a platform admin
 * pasting one by hand.
 *
 * The key is stored unverified: verification proves the account can write to
 * this district's Drive root folder, and a district usually has none yet at
 * creation time. It becomes usable the normal way — a platform admin (or a
 * future automated step) verifies it once a root folder exists.
 *
 * Throws on any failure rather than swallowing it. Every caller wraps this
 * in try/catch and logs instead of failing tenant creation — a district
 * with no dedicated key just keeps using the shared platform account,
 * exactly as it does today.
 */
export async function provisionTenantServiceAccount(
  tenantId: string,
  slug: string
): Promise<{ clientEmail: string }> {
  const projectId = await platformProjectId();
  const federated = federationConfigured();

  const iam = await iamClient();
  const accountId = accountIdFor(slug);

  let accountEmail: string;
  try {
    const created = await iam.projects.serviceAccounts.create({
      name: `projects/${projectId}`,
      requestBody: {
        accountId,
        serviceAccount: { displayName: `BoardDrive — ${slug}` },
      },
    });
    if (!created.data.email) throw new Error("IAM did not return a service account email");
    accountEmail = created.data.email;
  } catch (e) {
    // accountId already exists in this project — a re-provisioned slug, or a
    // retry after a partial failure. Reuse it: the goal is "this tenant ends
    // up with a key", not "always mint a brand-new account".
    if (statusOf(e) !== 409) throw e;
    accountEmail = `${accountId}@${projectId}.iam.gserviceaccount.com`;
  }

  // Both branches below retry a 404 for the same reason — a just-created account
  // is not yet visible to every IAM replica (see KEY_RETRY_DELAYS_MS), and that
  // is as true of setIamPolicy as it is of keys.create.
  let info: Awaited<ReturnType<typeof setServiceAccount>>["info"];
  let installId: string;

  if (federated) {
    for (let attempt = 0; ; attempt++) {
      try {
        await grantFederatedAccess(projectId, accountEmail);
        break;
      } catch (e) {
        if (statusOf(e) !== 404 || attempt >= KEY_RETRY_DELAYS_MS.length) throw e;
        console.warn(
          `[tenant-sa-provisioning] ${accountEmail} not visible to IAM yet; retrying workload identity grant (attempt ${attempt + 1})`
        );
        await sleep(KEY_RETRY_DELAYS_MS[attempt]);
      }
    }
    ({ info, installId } = await setFederatedServiceAccount(tenantId, accountEmail));
  } else {
    // Retried only on 404, and only because we just created this account — see
    // KEY_RETRY_DELAYS_MS. A 404 means no key was minted, so re-issuing is safe:
    // it cannot leave a stray key behind against the 10-key-per-account ceiling.
    let keyRes;
    for (let attempt = 0; ; attempt++) {
      try {
        keyRes = await iam.projects.serviceAccounts.keys.create({
          name: `projects/${projectId}/serviceAccounts/${accountEmail}`,
          requestBody: { privateKeyType: "TYPE_GOOGLE_CREDENTIALS_FILE" },
        });
        break;
      } catch (e) {
        if (statusOf(e) !== 404 || attempt >= KEY_RETRY_DELAYS_MS.length) throw e;
        console.warn(
          `[tenant-sa-provisioning] ${accountEmail} not visible to IAM yet; retrying key creation (attempt ${attempt + 1})`
        );
        await sleep(KEY_RETRY_DELAYS_MS[attempt]);
      }
    }
    if (!keyRes.data.privateKeyData) {
      throw new Error("IAM did not return key material");
    }
    const keyJson = Buffer.from(keyRes.data.privateKeyData, "base64").toString("utf8");

    ({ info, installId } = await setServiceAccount(tenantId, keyJson));
  }

  if (await workspaceGroupsConfigured()) {
    try {
      const group = await provisionTenantShareGroup(slug, info.clientEmail);
      const attached = await setShareGroupMetadata(
        tenantId,
        group.shareGroupEmail,
        group.shareGroupId,
        installId
      );
      if (!attached) {
        console.warn(
          `[tenant-sa-provisioning] share group created for ${slug} but another key landed before metadata was stored`
        );
      }
    } catch (err) {
      console.error(
        `[tenant-sa-provisioning] service account created for ${slug} but share group failed (non-fatal):`,
        err
      );
    }
  }

  const refreshed = await getServiceAccountInfo(tenantId);
  return { clientEmail: refreshed?.clientEmail ?? info.clientEmail };
}

/**
 * What `ensureTenantServiceAccount` found or did. Never an exception — see below.
 */
export type EnsureServiceAccountOutcome =
  | { status: "existing"; clientEmail: string }
  | { status: "created"; clientEmail: string; ready: boolean }
  | { status: "unavailable"; reason: string };

/**
 * Give this district its own Drive service account if it hasn't got one, at
 * the moment it first connects a folder.
 *
 * Provisioning at tenant-creation time cannot cover every district, and
 * deliberately doesn't: self-serve signup passes `provisionServiceAccount:
 * false` because a FREE district can't connect a Drive at all, and GCP's
 * default ceiling of 100 service accounts per project is not something to
 * spend on drive-by signups. Nothing then revisits that decision when the
 * district upgrades, so a district that pays and then connects a Shared Drive
 * arrives here with no account of its own — and every share instruction it is
 * given names the shared platform address, which is exactly the account this
 * whole mechanism exists to keep out of new districts' drives.
 *
 * Connecting a folder is the right moment because it is the first point where
 * the account is actually needed AND the caller can grant it access in the
 * same breath (POST /api/drive/share-folder shares the folder with whatever
 * address this returns). The plan check stays with the caller and still runs
 * first, so the FREE quota argument above is preserved: a district that cannot
 * connect a Drive never reaches this.
 *
 * **Never throws.** Every caller is a setup step whose fallback is the shared
 * platform account — the behaviour of every district before per-district
 * accounts existed. A deployment that has not granted the platform account
 * Service Account Creator gets `unavailable` and carries on exactly as it does
 * today, rather than having its Drive connection blocked by a provisioning
 * failure it cannot act on from here.
 *
 * The `created` outcome waits out key propagation before returning (see
 * `waitForTenantCredential`): the folder probe in `PUT /api/settings` runs
 * seconds later under this brand-new credential, and a token exchange Google
 * has not caught up with would surface there as "we can't open that folder".
 */
export async function ensureTenantServiceAccount(
  tenantId: string,
  slug: string
): Promise<EnsureServiceAccountOutcome> {
  try {
    const existing = await getServiceAccountInfo(tenantId);
    // Keyed on PRESENCE, not on verifiedAt — the same choice
    // `setupCredentialForTenant` and `driveShareEmailFor` make, and for the
    // same reason: an unverified account is precisely one that is waiting to
    // be shared into a folder, which is what the caller is about to do. Minting
    // a second account for it would strand the first.
    if (existing?.clientEmail) {
      return { status: "existing", clientEmail: existing.clientEmail };
    }

    const { clientEmail } = await provisionTenantServiceAccount(tenantId, slug);
    console.info(
      `[tenant-sa-provisioning] minted ${clientEmail} for tenant ${tenantId} on first Drive connection`
    );
    // The stored record is what getDriveAuthFor reads, and it just changed.
    clearAuthCache();
    const ready = await waitForTenantCredential(tenantId);
    return { status: "created", clientEmail, ready };
  } catch (err) {
    console.error(
      `[tenant-sa-provisioning] could not give tenant ${tenantId} its own Drive service account (falling back to the platform account):`,
      err
    );
    return {
      status: "unavailable",
      reason: err instanceof Error ? err.message : "Service account provisioning failed",
    };
  }
}

/**
 * Replace the KEY on `tenantId`'s existing service account, leaving the
 * account itself — and therefore its address — untouched.
 *
 * That is what makes this invisible to the district. Their Shared Drive grants
 * membership to the ADDRESS, not to any particular key, so a new key for
 * `bd-<slug>@…` needs no change on their side and produces nothing for them to
 * notice. Rotating the *account* would be a different operation entirely: a new
 * address, and a district superuser who has to add it as a Content Manager
 * before anything works again.
 *
 * Order is load → mint → store → PROVE → delete old, and every step of it
 * matters:
 *
 *  - Storing resets `verifiedAt` (see setServiceAccount), so between store and
 *    prove this district resolves to the platform account. For a district the
 *    platform account was never added to, that is a live outage — the same
 *    shape as the green-tests-404-uploads bug. So proving is not optional and
 *    not deferred; it happens in this call or the rotation is rolled back.
 *  - The old key is deleted LAST, and only once the new one is proven. Deleting
 *    first would make failure unrecoverable.
 *  - Rollback restores the old key AND re-stamps it verified. Re-stamping
 *    without a fresh probe is correct precisely here: the credential being
 *    restored held a `verifiedAt` moments ago and nothing about the district's
 *    Drive changed in between. Leaving it unverified would turn a failed
 *    rotation into the outage the rotation was careful to avoid.
 *
 * Cross-instance staleness is not a concern: getDriveAuthFor re-reads the
 * control DB on every Drive call and the auth cache compares key material, so
 * other running instances pick the new key up on their next call rather than
 * holding the old one until restart.
 *
 * Throws on any failure, having left the district on a working credential.
 */
export async function rotateTenantServiceAccountKey(
  tenantId: string
): Promise<{ clientEmail: string; oldKeyDeleted: boolean }> {
  const projectId = await platformProjectId();

  const existing = await getServiceAccountInfo(tenantId);
  if (!existing) {
    throw new Error("This district has no service account to rotate.");
  }
  // A federated district has no key, so there is nothing here to replace and
  // nothing that ages. Reporting that plainly beats the generic "stored key
  // could not be read" further down, which reads like corruption.
  if (existing.federated) {
    throw new Error(
      "This district authenticates by workload identity federation — there is no key to rotate."
    );
  }
  const rootFolderId = await getTenantSetting("driveRootFolderId", tenantId);
  if (!rootFolderId) {
    throw new Error(
      "This district has no Drive root folder, so a new key could not be proven. Set the folder first."
    );
  }

  // Kept for two reasons: the old key's private_key_id is the only handle for
  // deleting it from GCP, and the JSON itself is the rollback.
  const oldKeyJson = await getServiceAccountKey(tenantId);
  if (!oldKeyJson) {
    throw new Error("This district's stored key could not be read, so it cannot be rotated.");
  }
  let oldPrivateKeyId: string | undefined;
  try {
    oldPrivateKeyId = JSON.parse(oldKeyJson).private_key_id;
  } catch {
    // Rotation can still proceed — the district ends up on a good new key.
    // Only the cleanup of the old one is lost, and that is reported back.
  }

  const iam = await iamClient();
  const accountName = `projects/${projectId}/serviceAccounts/${existing.clientEmail}`;

  const keyRes = await iam.projects.serviceAccounts.keys.create({
    name: accountName,
    requestBody: { privateKeyType: "TYPE_GOOGLE_CREDENTIALS_FILE" },
  });
  if (!keyRes.data.privateKeyData) {
    throw new Error("IAM did not return key material");
  }
  const newKeyJson = Buffer.from(keyRes.data.privateKeyData, "base64").toString("utf8");
  const newKeyName = keyRes.data.name;

  const { installId } = await setServiceAccount(tenantId, newKeyJson);
  clearAuthCache();

  try {
    await proveTenantDriveAccess(tenantId, rootFolderId, { retryNewKeyPropagation: true });
    if (!(await markVerified(tenantId, installId))) {
      throw new Error(
        "Another key was installed for this district while this one was being proven."
      );
    }
  } catch (e) {
    // Put the district back on the credential that was working, then remove
    // the key nobody is using. Both are best-effort against an already-failing
    // request: the original error is what the admin needs to see.
    try {
      const { installId: restoredInstallId } = await setServiceAccount(tenantId, oldKeyJson);
      await markVerified(tenantId, restoredInstallId);
      clearAuthCache();
    } catch (restoreErr) {
      console.error(
        "[tenant-sa-provisioning] rotation rollback FAILED — district may be on an unverified key:",
        restoreErr
      );
    }
    if (newKeyName) {
      await iam.projects.serviceAccounts.keys
        .delete({ name: newKeyName })
        .catch(() => {
          // Counts against the 10-key ceiling until someone clears it, which
          // is a far smaller problem than the failure being reported.
        });
    }
    throw e;
  }

  // Past the point of no return for the district: they are on the new key and
  // it is proven. A failure to delete the old key is untidy, not harmful, so it
  // is reported rather than thrown.
  let oldKeyDeleted = false;
  if (oldPrivateKeyId) {
    try {
      await iam.projects.serviceAccounts.keys.delete({
        name: `${accountName}/keys/${oldPrivateKeyId}`,
      });
      oldKeyDeleted = true;
    } catch (e) {
      console.error(
        `[tenant-sa-provisioning] rotated ${existing.clientEmail} but could not delete the old key:`,
        e
      );
    }
  }

  clearAuthCache();
  return { clientEmail: existing.clientEmail, oldKeyDeleted };
}

/**
 * Make the district's recorded share group real, creating or recreating it.
 *
 * A stored `shareGroupEmail` is not evidence that the group exists. It went
 * missing for at least one district — the record named
 * `{slug}@share.boarddrive.com`, the Workspace had no such group, and nothing
 * in the product could tell, because every surface that hands out a share
 * address reads the record and stops there. The district was then asked to
 * grant a Drive permission to an address Google cannot resolve, which fails as
 * "there is no Google account associated with this email address" — a message
 * about their Workspace, for a gap in ours. Worse, the repair tool refused to
 * run: "Create share group" was gated on the record being EMPTY, so the one
 * district that needed a group made had the button hidden and the API no-op.
 *
 * So this checks Google rather than the record, and is the shared body of both
 * the connect path and that button.
 *
 * Returns null when there is nothing to do or nothing can be done: Workspace
 * groups unconfigured, no service account yet, or `shareGroupExists` could not
 * get an answer — a district keeps the address it has rather than being handed
 * a new one off the back of a 403.
 */
export async function ensureTenantShareGroup(
  tenantId: string,
  slug: string
): Promise<{ shareGroupEmail: string; repaired: boolean } | null> {
  if (!(await workspaceGroupsConfigured())) return null;

  const info = await getServiceAccountInfo(tenantId);
  if (!info?.clientEmail) return null;

  if (info.shareGroupEmail) {
    const exists = await shareGroupExists(info.shareGroupEmail);
    // `null` is "could not tell", and is deliberately NOT a repair trigger.
    if (exists !== false) return { shareGroupEmail: info.shareGroupEmail, repaired: false };
    console.warn(
      `[tenant-sa-provisioning] ${slug} has ${info.shareGroupEmail} on record but no such ` +
        `group exists — recreating it`
    );
  }

  // `provisionTenantShareGroup` recomputes the address from the CURRENT slug,
  // so a record left behind by a rename is corrected here too rather than
  // recreating an address nobody would be told to use.
  const group = await provisionTenantShareGroup(slug, info.clientEmail);
  const installId = await getServiceAccountInstallId(tenantId);
  if (!installId) {
    throw new Error("This district's service account disappeared while the share group was being created.");
  }
  const attached = await setShareGroupMetadata(
    tenantId,
    group.shareGroupEmail,
    group.shareGroupId,
    installId
  );
  if (!attached) {
    throw new Error(
      "Another key was installed for this district while the share group was being saved. Create the share group again."
    );
  }
  return { shareGroupEmail: group.shareGroupEmail, repaired: !!info.shareGroupEmail };
}

/**
 * Create a Workspace share group for a tenant that already has a service account.
 *
 * The platform-UI button and the backfill script. Thin over
 * `ensureTenantShareGroup` so both of them REPAIR a record whose group is gone
 * rather than reporting success and changing nothing — which is what this did
 * when it early-returned on any stored address.
 */
export async function provisionTenantShareGroupOnly(
  tenantId: string,
  slug: string
): Promise<{ shareGroupEmail: string }> {
  const info = await getServiceAccountInfo(tenantId);
  if (!info?.clientEmail) {
    throw new Error("This district has no service account on record.");
  }
  if (!(await workspaceGroupsConfigured())) {
    throw new Error(
      "Workspace share groups are not configured (DRIVE_SHARE_EMAIL_DOMAIN, GOOGLE_WORKSPACE_ADMIN_EMAIL, domain-wide delegation)."
    );
  }
  const result = await ensureTenantShareGroup(tenantId, slug);
  if (!result) {
    throw new Error("This district's share group could not be created.");
  }
  return { shareGroupEmail: result.shareGroupEmail };
}

export async function deleteTenantServiceAccount(tenantId: string): Promise<void> {
  const info = await getServiceAccountInfo(tenantId);
  if (!info) return;

  const { shareGroupEmail, shareGroupId } = await getShareGroupMetadata(tenantId);
  if (shareGroupEmail || shareGroupId) {
    try {
      await deleteTenantShareGroup(shareGroupId ?? undefined, shareGroupEmail ?? undefined);
    } catch (e) {
      console.error(
        `[tenant-sa-provisioning] could not delete share group for tenant ${tenantId} (continuing with SA delete):`,
        e
      );
    }
  }

  const iam = await iamClient();
  try {
    await iam.projects.serviceAccounts.delete({
      name: `projects/-/serviceAccounts/${info.clientEmail}`,
    });
  } catch (e) {
    // Already gone — removed by hand in GCP Console, or a prior attempt at
    // this same cleanup that didn't get to clear the DB reference. That is
    // the state this function exists to reach, not a failure.
    if (statusOf(e) === 404) return;
    throw e;
  }
}
