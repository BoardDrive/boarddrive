/**
 * Google Workspace groups for per-district Drive sharing.
 *
 * District IT shares their Shared Drive with `{slug}@share.boarddrive.com`
 * instead of a `*.iam.gserviceaccount.com` address. The group's only member is
 * that district's dedicated service account, so Drive API traffic still runs
 * under the SA key.
 */
import { admin } from "@googleapis/admin";
import { groupssettings } from "@googleapis/groupssettings";
import { getWorkspaceAdminAuth } from "./credentials";
import { platformDriveConfigured } from "./drive-credential";
import { platformFetch } from "./gaxios-fetch";

const TAG = "[workspace-groups]";

function statusOf(e: unknown): number | undefined {
  return (
    (e as { code?: number })?.code ?? (e as { response?: { status?: number } })?.response?.status
  );
}

export function driveShareEmailDomain(): string | null {
  const domain = process.env.DRIVE_SHARE_EMAIL_DOMAIN?.trim().toLowerCase();
  return domain || null;
}

export function workspaceAdminEmail(): string | null {
  const email = process.env.GOOGLE_WORKSPACE_ADMIN_EMAIL?.trim();
  return email || null;
}

/** Platform SA + admin impersonation subject + share domain are all configured. */
export async function workspaceGroupsConfigured(): Promise<boolean> {
  if (!driveShareEmailDomain() || !workspaceAdminEmail()) return false;
  return platformDriveConfigured();
}

export function shareGroupEmailForSlug(slug: string): string {
  const domain = driveShareEmailDomain();
  if (!domain) {
    throw new Error("DRIVE_SHARE_EMAIL_DOMAIN is not configured");
  }
  return `${slug.toLowerCase()}@${domain}`;
}

async function adminClients() {
  const auth = await getWorkspaceAdminAuth();
  if (!auth) {
    throw new Error(
      "Workspace Admin API is not configured (googleServiceAccountKey, GOOGLE_WORKSPACE_ADMIN_EMAIL, domain-wide delegation)"
    );
  }
  return {
    directory: admin({ version: "directory_v1", auth, fetchImplementation: platformFetch }),
    groupSettings: groupssettings({
      version: "v1",
      auth,
      fetchImplementation: platformFetch,
    }),
  };
}

async function enableExternalMembers(groupEmail: string): Promise<boolean> {
  const { groupSettings } = await adminClients();
  try {
    await groupSettings.groups.patch({
      groupUniqueId: groupEmail,
      requestBody: { allowExternalMembers: "true" },
    });
    return true;
  } catch (e) {
    console.warn(
      `${TAG} could not patch group settings for ${groupEmail} (allowExternalMembers). ` +
        `Adding a *.iam.gserviceaccount.com member will likely fail next:`,
      e
    );
    return false;
  }
}

/**
 * How long to wait for a just-added member to read back from the Directory.
 *
 * `members.insert` returns before the membership is visible everywhere, and
 * what consumes it is a Drive ACL: the district shares their folder with the
 * GROUP, and Drive has to resolve that grant through to the service account.
 * Until it does, the account sees a 404 on the folder — which is the same
 * answer Drive gives for a folder nobody shared at all, so the setup flow
 * reports "we can't open that folder" for a share that was granted correctly.
 *
 * Spending the wait here is nearly free: this runs when the Connect Google
 * Drive modal opens, minutes before the admin comes back from making their
 * Shared Drive. Spending it at the probe would be a spinner they watch.
 *
 * Confirming the Directory read is not proof that Drive has caught up — they
 * are different systems — which is why the flow also retries a needs-share
 * that lands right after a successful share (see `shareSettleDelay`). This is
 * the cheap half, taken where the time is already being spent.
 */
const MEMBER_VISIBLE_DELAYS_MS = [1000, 2000, 3000, 5000];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Poll until the membership reads back, or the window runs out.
 *
 * Never throws and never fails provisioning: the member was inserted, and an
 * unconfirmed read means we stopped waiting, not that anything is wrong.
 */
async function confirmMemberVisible(
  groupKey: string,
  memberKey: string
): Promise<boolean> {
  const { directory } = await adminClients();
  for (let attempt = 0; ; attempt++) {
    try {
      await directory.members.get({ groupKey, memberKey });
      return true;
    } catch (e) {
      // Only a 404 is "not yet". Anything else is a different problem, and one
      // this function is not the place to report.
      if (statusOf(e) !== 404 || attempt >= MEMBER_VISIBLE_DELAYS_MS.length) return false;
      await sleep(MEMBER_VISIBLE_DELAYS_MS[attempt]);
    }
  }
}

async function addServiceAccountMember(groupKey: string, serviceAccountEmail: string) {
  const { directory } = await adminClients();
  try {
    await directory.members.insert({
      groupKey,
      requestBody: {
        email: serviceAccountEmail,
        role: "MEMBER",
      },
    });
  } catch (e) {
    if (statusOf(e) === 409) return;
    throw e;
  }
}

/**
 * Create (or reuse) a share group and add the district service account as a member.
 */
export async function provisionTenantShareGroup(
  slug: string,
  serviceAccountEmail: string
): Promise<{ shareGroupEmail: string; shareGroupId: string }> {
  const shareGroupEmail = shareGroupEmailForSlug(slug);
  const { directory } = await adminClients();

  let shareGroupId: string;
  try {
    const created = await directory.groups.insert({
      requestBody: {
        email: shareGroupEmail,
        name: `BoardDrive — ${slug}`,
        description: `BoardDrive Drive share group for district slug ${slug}`,
      },
    });
    shareGroupId = created.data.id ?? shareGroupEmail;
  } catch (e) {
    if (statusOf(e) !== 409) throw e;
    const existing = await directory.groups.get({ groupKey: shareGroupEmail });
    shareGroupId = existing.data.id ?? shareGroupEmail;
  }

  const externalAllowed = await enableExternalMembers(shareGroupEmail);
  try {
    await addServiceAccountMember(shareGroupEmail, serviceAccountEmail);
  } catch (e) {
    if (!externalAllowed) {
      throw new Error(
        `Could not add ${serviceAccountEmail} to ${shareGroupEmail}. ` +
          `The group may not allow external members (allowExternalMembers patch failed). ` +
          (e instanceof Error ? e.message : String(e))
      );
    }
    throw e;
  }

  if (!(await confirmMemberVisible(shareGroupEmail, serviceAccountEmail))) {
    console.warn(
      `${TAG} ${serviceAccountEmail} was added to ${shareGroupEmail} but did not read back ` +
        `within the propagation window. Drive may refuse the group's access briefly.`
    );
  }

  return { shareGroupEmail, shareGroupId };
}

/**
 * Does this group actually exist in the Workspace?
 *
 * `true` / `false` are answers; **`null` means we could not tell** — a 403 on
 * the Admin SDK, a quota refusal, a network failure. The distinction is the
 * whole point of the tri-state: callers repair on `false`, and a repair driven
 * off a transient error would delete-and-recreate a working group, or worse,
 * hand a district a second address while the first one is the one on their
 * Shared Drive.
 *
 * Needed because nothing else re-checks. A stored `shareGroupEmail` is taken
 * on faith by every surface that hands out a share address, so a record that
 * outlives its group turns into a Drive 400 at the far end of the setup flow
 * ("no Google account associated with this email address"), pointing at the
 * district's Workspace rather than at ours.
 */
export async function shareGroupExists(shareGroupEmail: string): Promise<boolean | null> {
  const { directory } = await adminClients();
  try {
    await directory.groups.get({ groupKey: shareGroupEmail });
    return true;
  } catch (e) {
    if (statusOf(e) === 404) return false;
    console.warn(
      `${TAG} could not confirm whether ${shareGroupEmail} exists; leaving it as recorded:`,
      e
    );
    return null;
  }
}

/** Ensure an existing group includes this service account (paste / recovery). */
export async function ensureShareGroupMember(
  shareGroupEmail: string,
  serviceAccountEmail: string
): Promise<void> {
  await addServiceAccountMember(shareGroupEmail, serviceAccountEmail);
}

/** Drop a previous service account from the group. 404 = already gone. */
export async function removeShareGroupMember(
  shareGroupEmail: string,
  serviceAccountEmail: string
): Promise<void> {
  const { directory } = await adminClients();
  try {
    await directory.members.delete({
      groupKey: shareGroupEmail,
      memberKey: serviceAccountEmail,
    });
  } catch (e) {
    if (statusOf(e) === 404) return;
    throw e;
  }
}

export async function deleteTenantShareGroup(
  shareGroupId: string | undefined,
  shareGroupEmail: string | undefined
): Promise<void> {
  const groupKey = shareGroupEmail ?? shareGroupId;
  if (!groupKey) return;

  const { directory } = await adminClients();
  try {
    await directory.groups.delete({ groupKey });
  } catch (e) {
    if (statusOf(e) === 404) return;
    throw e;
  }
}
