/**
 * The per-district secret in the intake address.
 *
 * Minted lazily on first read rather than at provisioning time, so districts
 * that predate this feature get one the moment an admin looks at the setting,
 * and a district that never turns the feature on never has a secret sitting in
 * its settings table.
 *
 * Rotating is deletion: clear the row and the next read mints a new one, which
 * changes the address and makes the old one stop resolving. That is the whole
 * recovery story for an address that leaked into a public agenda packet.
 */
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { settings } from "@/lib/db/schema";
import { clearSettingsCache, getPlatformSetting, getTenantSetting } from "@/lib/settings";
import { buildIntakeAddress } from "./address";

const TOKEN_SETTING_KEY = "agendaEmailToken";

/** 16 bytes. The token's job is to stop a district's intake address being
 *  derivable from its (public) slug, not to be a password. */
const TOKEN_BYTES = 16;

export async function getOrCreateIntakeToken(tenantId: string): Promise<string> {
  const existing = await getTenantSetting(TOKEN_SETTING_KEY, tenantId);
  if (existing) return existing;

  const token = randomBytes(TOKEN_BYTES).toString("hex");
  const db = await getTenantDb(tenantId);
  await db
    .insert(settings)
    .values({ key: TOKEN_SETTING_KEY, value: token })
    .onConflictDoNothing({ target: settings.key });
  clearSettingsCache();

  // Re-read rather than returning `token`: a concurrent first read may have
  // won the insert, and the address we hand back has to be the one that will
  // actually resolve.
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, TOKEN_SETTING_KEY))
    .limit(1);
  return row?.value ?? token;
}

/** The token as stored, without minting one. Used on the receiving path, where
 *  a district with no token has simply never enabled the feature. */
export async function getIntakeToken(tenantId: string): Promise<string | null> {
  return getTenantSetting(TOKEN_SETTING_KEY, tenantId);
}

/**
 * The address to show a district, or null when no receiving domain is
 * configured for the deployment — in which case nothing can arrive and there is
 * no address to show.
 */
export async function getIntakeAddress(
  tenantId: string,
  slug: string
): Promise<string | null> {
  const domain = await getPlatformSetting("agendaEmailDomain");
  if (!domain) return null;
  return buildIntakeAddress(slug, await getOrCreateIntakeToken(tenantId), domain);
}
