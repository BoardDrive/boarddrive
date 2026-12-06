/**
 * Pricing groups — a negotiated price list shared by a set of districts.
 *
 * A county co-op, a regional service agency or a state contract agrees a Core
 * price ("Marion County districts pay $2,000/yr for Core"), and every member
 * district still buys, pays and cancels entirely on its own: its own Stripe
 * customer, its own subscription, its own card. The group changes exactly one
 * thing — which Core price id its checkout references — and nothing about who
 * owes the money. Add-ons (Public Portal, Pro) are always list price.
 *
 * That is why this is a price rather than a coupon, and there are no coupons:
 * a percentage off a published number makes every invoice an arithmetic
 * question a business office has to reconcile. A negotiated Core rate is the
 * only way to pay less than list.
 *
 * The group's slug travels into the Stripe item price map as a key segment
 * (`group:<slug>:CORE:year`), which is the whole integration:
 * `priceIdsForPlan()` reads it, `itemForPriceId()` strips it, and
 * grandfathering falls out for free because a subscription references a
 * price id rather than a number.
 *
 * **This module is deliberately outside `src/ee/`**, unlike the rest of
 * billing. It touches no Stripe object — it is control-DB rows and nothing
 * else — and one of its callers is `POST /api/signup`, a public route with no
 * session, no plan and therefore no capability gate to pass. A district that
 * qualifies for a county rate has to be enrolled the moment it signs up, on
 * FREE, before it has bought anything; a control that must run for a FREE
 * district on an ungated path cannot be EE. Same reasoning as
 * `src/lib/privacy/`. The Stripe half — minting the prices, resolving which
 * price id a district buys at — stays in `src/ee/billing/catalog.ts`.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { pricingGroupDomains, pricingGroups, tenants } from "@/lib/db/control-schema";
import {
  isPersonalEmailDomain,
  normalizeEmailDomain,
  parseEmailDomainList,
} from "@/lib/signup/domain";

export type PricingGroupRow = typeof pricingGroups.$inferSelect;

/** How many districts buy through each group, and which domains enrol into it. */
interface PricingGroupWithUsage extends PricingGroupRow {
  memberCount: number;
  domains: string[];
}

export async function listPricingGroups(): Promise<PricingGroupWithUsage[]> {
  const db = getControlDb();
  const [groups, members, domains] = await Promise.all([
    db.select().from(pricingGroups).orderBy(asc(pricingGroups.name)),
    db.select({ id: tenants.id, pricingGroupId: tenants.pricingGroupId }).from(tenants),
    db.select().from(pricingGroupDomains).orderBy(asc(pricingGroupDomains.domain)),
  ]);

  const counts = new Map<string, number>();
  for (const member of members) {
    if (!member.pricingGroupId) continue;
    counts.set(member.pricingGroupId, (counts.get(member.pricingGroupId) ?? 0) + 1);
  }
  const byGroup = new Map<string, string[]>();
  for (const row of domains) {
    const list = byGroup.get(row.pricingGroupId) ?? [];
    list.push(row.domain);
    byGroup.set(row.pricingGroupId, list);
  }

  return groups.map((group) => ({
    ...group,
    memberCount: counts.get(group.id) ?? 0,
    domains: byGroup.get(group.id) ?? [],
  }));
}

export async function getPricingGroup(groupId: string): Promise<PricingGroupRow | null> {
  const rows = await getControlDb()
    .select()
    .from(pricingGroups)
    .where(eq(pricingGroups.id, groupId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The group a district buys through, or null when it pays list price.
 *
 * Read on every quote, checkout and plan change, so it is one indexed lookup
 * followed by one primary-key lookup rather than a join — the tenant row is
 * almost always already warm.
 */
export async function pricingGroupForTenant(
  tenantId: string
): Promise<PricingGroupRow | null> {
  const rows = await getControlDb()
    .select({ pricingGroupId: tenants.pricingGroupId })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  const groupId = rows[0]?.pricingGroupId;
  return groupId ? getPricingGroup(groupId) : null;
}

export async function createPricingGroup(input: {
  slug: string;
  name: string;
  annualCents: Record<string, number>;
}): Promise<PricingGroupRow> {
  const [row] = await getControlDb()
    .insert(pricingGroups)
    .values({ slug: input.slug, name: input.name, annualCents: input.annualCents })
    .returning();
  return row;
}

/**
 * Rename a group or reprice it. Touches no Stripe object: prices there are
 * immutable, so a new rate does nothing until `syncCatalog()` mints the price
 * for it — the same staleness the platform list price has, surfaced the same
 * way on the Billing page.
 */
export async function updatePricingGroup(
  groupId: string,
  patch: { name?: string; annualCents?: Record<string, number> }
): Promise<PricingGroupRow | null> {
  const [row] = await getControlDb()
    .update(pricingGroups)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(pricingGroups.id, groupId))
    .returning();
  return row ?? null;
}

/**
 * Dissolve a group. Members fall back to list pricing via `ON DELETE SET NULL`
 * — but only for what they buy NEXT: a district already subscribed keeps
 * paying the price its subscription references until it changes plan, exactly
 * as it would after any other price change. Deleting a group is therefore not
 * a way to reprice existing members; moving them and having them change plan
 * is.
 */
export async function deletePricingGroup(groupId: string): Promise<boolean> {
  const rows = await getControlDb()
    .delete(pricingGroups)
    .where(eq(pricingGroups.id, groupId))
    .returning({ id: pricingGroups.id });
  return rows.length > 0;
}

/** Put a district on a group's price list, or back on list pricing with null. */
export async function setTenantPricingGroup(
  tenantId: string,
  groupId: string | null
): Promise<void> {
  await getControlDb()
    .update(tenants)
    .set({ pricingGroupId: groupId, updatedAt: new Date() })
    .where(eq(tenants.id, tenantId));
}

/* ── Enrolling by email domain ───────────────────────────────────────────── */

interface AddDomainsReport {
  /** Newly claimed for this group. */
  added: string[];
  /** This group already had them — asked for a state that already holds. */
  alreadyHere: string[];
  /** Another group has them, named so the admin knows who to go and ask. */
  taken: { domain: string; groupName: string }[];
  /** Personal mail providers, refused. */
  personal: string[];
  /** Looked like an address and was not one. */
  invalid: string[];
}

/**
 * Claim email domains for a group from a pasted block of addresses, so a
 * district signing up from one is enrolled without anyone remembering to do it.
 *
 * Takes a blob rather than one domain because what an administrator has to hand
 * is a county's roster, not a domain — and one line is just a list of one, so
 * there is a single code path for both.
 *
 * Two refusals are decided before the database: `personal` (gmail.com and
 * friends — claiming one would put every district that signed up from a
 * personal address onto this county's negotiated rate, the same reason signup
 * refuses them) and `invalid`.
 *
 * The third is decided BY the database. Every candidate is inserted with
 * `onConflictDoNothing`, and whatever does not come back is then looked up to
 * see who holds it. `domain` is the table's PRIMARY KEY, so a domain two admins
 * claim at the same instant is resolved by the insert rather than by a check
 * that could race between reading and writing — and the loser is told which
 * group won.
 */
export async function addPricingGroupDomains(
  groupId: string,
  input: string
): Promise<AddDomainsReport> {
  const { domains, invalid } = parseEmailDomainList(input);
  const personal = domains.filter(isPersonalEmailDomain);
  const candidates = domains.filter((domain) => !isPersonalEmailDomain(domain));

  const report: AddDomainsReport = {
    added: [],
    alreadyHere: [],
    taken: [],
    personal,
    invalid,
  };
  if (candidates.length === 0) return report;

  const db = getControlDb();
  const inserted = await db
    .insert(pricingGroupDomains)
    .values(candidates.map((domain) => ({ domain, pricingGroupId: groupId })))
    .onConflictDoNothing()
    .returning({ domain: pricingGroupDomains.domain });

  // Derived from `candidates` rather than from the returned rows, so the report
  // reads back in the order the administrator pasted.
  const addedSet = new Set(inserted.map((row) => row.domain));
  report.added = candidates.filter((domain) => addedSet.has(domain));

  const conflicted = candidates.filter((domain) => !addedSet.has(domain));
  if (conflicted.length === 0) return report;

  const owners = await db
    .select({
      domain: pricingGroupDomains.domain,
      pricingGroupId: pricingGroupDomains.pricingGroupId,
      groupName: pricingGroups.name,
    })
    .from(pricingGroupDomains)
    .innerJoin(pricingGroups, eq(pricingGroups.id, pricingGroupDomains.pricingGroupId))
    .where(inArray(pricingGroupDomains.domain, conflicted));

  for (const domain of conflicted) {
    const owner = owners.find((row) => row.domain === domain);
    // Gone between the insert and this read — a concurrent removal. Reporting
    // it as claimed would be wrong, and nothing was added either.
    if (!owner) continue;
    if (owner.pricingGroupId === groupId) report.alreadyHere.push(domain);
    else report.taken.push({ domain, groupName: owner.groupName });
  }

  return report;
}

export async function removePricingGroupDomain(
  groupId: string,
  domain: string
): Promise<boolean> {
  const normalized = normalizeEmailDomain(domain);
  if (!normalized) return false;
  const rows = await getControlDb()
    .delete(pricingGroupDomains)
    .where(
      and(
        eq(pricingGroupDomains.domain, normalized),
        // Scoped to the group so a stale page cannot delete another group's
        // claim on a domain that moved between the render and the click.
        eq(pricingGroupDomains.pricingGroupId, groupId)
      )
    )
    .returning({ domain: pricingGroupDomains.domain });
  return rows.length > 0;
}

async function pricingGroupIdForDomain(domain: string): Promise<string | null> {
  const rows = await getControlDb()
    .select({ pricingGroupId: pricingGroupDomains.pricingGroupId })
    .from(pricingGroupDomains)
    .where(eq(pricingGroupDomains.domain, domain))
    .limit(1);
  return rows[0]?.pricingGroupId ?? null;
}

/**
 * The group a district signing up from this email domain should be enrolled
 * into, or null.
 *
 * Exact match only — no parent-domain walk. `d901.org` must not enrol anyone
 * at `notd901.org`, and matching a suffix would also make `org` or `k12.il.us`
 * claimable, which would hand a county rate to an entire state.
 */
export async function pricingGroupForEmailDomain(
  emailOrDomain: string
): Promise<PricingGroupRow | null> {
  const domain = normalizeEmailDomain(emailOrDomain);
  if (!domain) return null;
  const groupId = await pricingGroupIdForDomain(domain);
  return groupId ? getPricingGroup(groupId) : null;
}
