/**
 * Proving a district's own service account can actually write to its Drive.
 *
 * This is what `verifiedAt` attests, and it is deliberately a WRITE rather than
 * a read: a service account can often see a Shared Drive folder it has no
 * permission to add files to, and the difference only shows up at the first
 * real upload — which is the worst possible time to find out.
 *
 * Extracted so key installation and key rotation prove the same thing the same
 * way. They must: `credentialForTenant` gates live traffic on `verifiedAt`, so
 * anything that sets it is deciding whether every Drive call in a district runs
 * on that district's account or falls back to the shared platform one.
 */
import { uploadFile, deleteFile, pingCredential } from "./drive";

/**
 * How long to keep retrying after a freshly minted key is refused.
 *
 * A new key is not usable the instant IAM hands it over — the same propagation
 * shape as a newly created service account (see KEY_RETRY_DELAYS_MS in
 * tenant-service-account-provisioning.ts), one resource down. Without this a
 * rotation reports "the new key doesn't work" for a key that works fine a few
 * seconds later, and rolls itself back for no reason.
 *
 * ~35s across seven attempts, which needs the route to raise `maxDuration`.
 * The first version allowed 7s and was chosen on a guess; Google's own
 * guidance is that a new key can take up to a minute, so a short window here
 * turns a routine rotation into a coin flip.
 *
 * Only consulted when the caller asks for it. Installing a pasted key does NOT
 * retry: that key is usually minutes or hours old, so a refusal there means a
 * genuinely bad key and waiting only delays the bad news.
 */
const NEW_KEY_RETRY_DELAYS_MS = [2000, 3000, 5000, 8000, 8000, 9000];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function statusOf(e: unknown): number | undefined {
  return (
    (e as { code?: number })?.code ?? (e as { response?: { status?: number } })?.response?.status
  );
}

/**
 * Does this failure look like a key Google has not finished publishing?
 *
 * The important case is the one that is NOT a Drive error at all. A key IAM
 * has issued but not yet propagated fails at token exchange —
 * `POST oauth2.googleapis.com/token` answering
 * `400 invalid_grant: Invalid JWT Signature` — which happens before any Drive
 * API call and therefore never surfaces as a Drive 401 or 403.
 *
 * Watching only for 401/403 is what made the first version of this retry never
 * fire: a real rotation failed on its first attempt and rolled back, having
 * waited zero seconds for the propagation it was written to absorb.
 *
 * `invalid_grant` is not exclusively propagation — a deleted or malformed key
 * says the same thing. That is acceptable because this is only consulted right
 * after minting a key, where propagation is overwhelmingly the likelier of the
 * two, and the cost of being wrong is a rotation that reports its failure
 * ~35 seconds later than it could have.
 */
function looksUnpublished(e: unknown): boolean {
  const status = statusOf(e);
  // A Drive-level refusal immediately after minting, once auth itself works.
  if (status === 401 || status === 403) return true;
  const message = e instanceof Error ? e.message : String(e);
  return /invalid_grant|Invalid JWT Signature/i.test(message);
}

/**
 * Wait until a district's freshly minted credential is one Google will accept.
 *
 * Called right after provisioning an account, and only then. Everything the
 * setup flow does next — sharing the folder with that address, probing the
 * folder under it, the upload test — runs seconds later, well inside the
 * window where a new key still fails at token exchange (see `looksUnpublished`).
 * Absorbing that here keeps a propagation delay from surfacing as a sharing
 * problem three steps downstream, where the advice it produces is wrong.
 *
 * Never throws, and a false is not a failure to report: the steps that follow
 * do their own checking and say something useful about whatever they hit. This
 * only buys them a credential that has stopped being new.
 */
export async function waitForTenantCredential(tenantId: string): Promise<boolean> {
  const cred = { kind: "tenant" as const, tenantId };
  for (let attempt = 0; ; attempt++) {
    try {
      await pingCredential(cred);
      return true;
    } catch (e) {
      if (!looksUnpublished(e) || attempt >= NEW_KEY_RETRY_DELAYS_MS.length) {
        if (attempt >= NEW_KEY_RETRY_DELAYS_MS.length) {
          console.warn(
            `[tenant-drive-probe] tenant ${tenantId} credential still unaccepted after the propagation window; continuing`
          );
        }
        // Anything that is not propagation — a 403 on the Drive API itself,
        // say — is the next step's to report, with the context to describe it.
        return false;
      }
      await sleep(NEW_KEY_RETRY_DELAYS_MS[attempt]);
    }
  }
}

/**
 * Write a probe file to `rootFolderId` as `tenantId`'s own service account,
 * then remove it. Resolves when the account can write; throws the Drive error
 * otherwise, for the caller to turn into a message.
 *
 * Runs under `{ kind: "tenant" }` explicitly rather than
 * `credentialForTenant`, which would answer "platform" for exactly the key
 * this is trying to prove.
 *
 * @param retryNewKeyPropagation retry a refusal that looks like a key IAM has
 *   not finished publishing. Pass true only right after minting one.
 */
export async function proveTenantDriveAccess(
  tenantId: string,
  rootFolderId: string,
  { retryNewKeyPropagation = false }: { retryNewKeyPropagation?: boolean } = {}
): Promise<void> {
  const cred = { kind: "tenant" as const, tenantId };
  const delays = retryNewKeyPropagation ? NEW_KEY_RETRY_DELAYS_MS : [];

  for (let attempt = 0; ; attempt++) {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const probe = await uploadFile(
        cred,
        `BoardDrive service account test ${stamp}.txt`,
        "text/plain",
        Buffer.from(
          "BoardDrive service account test — safe to delete. Written to confirm this district's own service account can write to its Drive.\n",
          "utf8"
        ),
        rootFolderId
      );
      await deleteFile(cred, probe.id).catch(() => {
        // deleteFile already falls back to trashing on Shared Drives. A probe
        // left behind is litter, not a failure — the write is what was being
        // proven and it succeeded.
      });
      return;
    } catch (e) {
      // Deliberately NOT retrying 404. That is the folder being unreachable,
      // which for a key auth already accepted means the account is not a member
      // of the drive — no amount of waiting fixes it, and retrying would only
      // make a genuine misconfiguration take half a minute longer to report.
      if (!looksUnpublished(e) || attempt >= delays.length) throw e;
      console.warn(
        `[tenant-drive-probe] tenant ${tenantId} key not accepted yet (${
          e instanceof Error ? e.message : e
        }); retrying (attempt ${attempt + 1} of ${delays.length})`
      );
      await sleep(delays[attempt]);
    }
  }
}
