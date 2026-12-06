import { randomUUID } from "node:crypto";
import { and, asc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { getTenantDb } from "@/lib/db/tenant-db";
import { helpVideoViews } from "@/lib/db/schema";
import { helpVideoRewards } from "@/lib/db/control-schema";
import { getPlatformSettings, getTenantSetting } from "@/lib/settings";
import { PLATFORM_ADMIN_USER_ID, platformAdminEmail } from "@/lib/platform-admin";
import { HELP_TOPICS } from "@/lib/help/registry";
import { guideVideoSeconds, guidesWithVideo } from "@/lib/help/guides";
import type { Role } from "@/lib/types";
import {
  LIVE_REWARD_STATUSES,
  REWARD_PARTICIPANTS_SETTING_KEY,
  REWARD_SETTING_KEYS,
  overYearlyCap,
  parseParticipants,
  parseRewardConfig,
  yearStart,
  type HelpVideoProgress,
  type HelpVideoRewardStatus,
  type RewardConfig,
} from "./reward-config";

/**
 * Help-video gift card — server half. The rules are in ./reward-config.ts.
 *
 * Views live in the tenant DB (`helpVideoViews`); cards live in the control DB
 * (`helpVideoRewards`) because the platform pays and the yearly cap is per
 * person across districts. No money moves here: a card is created ELIGIBLE (or
 * HELD_CAP) and waits for a platform admin to Send it from /platform/rewards.
 */

/**
 * Guide videos a person can actually reach: those a help topic plays. A guide
 * no topic claims (see UNCLAIMED in guides.test.ts) has no Watch button, so it
 * cannot count toward anything.
 */
function rewardableVideoKeys(): string[] {
  const claimed = new Set(HELP_TOPICS.map((t) => t.guide).filter(Boolean));
  return guidesWithVideo().filter((g) => claimed.has(g) && guideVideoSeconds(g) !== null);
}

export function isRewardableVideo(key: string): boolean {
  return rewardableVideoKeys().includes(key);
}

export async function getRewardConfig(): Promise<RewardConfig> {
  const raw = await getPlatformSettings(Object.values(REWARD_SETTING_KEYS));
  return parseRewardConfig(raw, rewardableVideoKeys().length);
}

export async function getParticipants(tenantId: string): Promise<string[]> {
  return parseParticipants(await getTenantSetting(REWARD_PARTICIPANTS_SETTING_KEY, tenantId));
}

/**
 * Members of this district who hold a card this year (any status but
 * DECLINED). Each holds a participant slot until Jan 1 even after being taken
 * off the list, so a district cannot rotate more than its limit through.
 */
export async function slotHoldersThisYear(tenantId: string, now = new Date()): Promise<Set<string>> {
  const rows = await getControlDb()
    .selectDistinct({ userId: helpVideoRewards.userId })
    .from(helpVideoRewards)
    .where(
      and(
        eq(helpVideoRewards.tenantId, tenantId),
        gte(helpVideoRewards.createdAt, yearStart(now)),
        inArray(helpVideoRewards.status, [...LIVE_REWARD_STATUSES])
      )
    );
  return new Set(rows.map((r) => r.userId));
}

/** Cents paid or awaiting payment this calendar year for this address, across districts. */
export async function earnedThisYearCents(email: string, now = new Date()): Promise<number> {
  const [row] = await getControlDb()
    .select({ total: sql<string | null>`sum(${helpVideoRewards.amountCents})` })
    .from(helpVideoRewards)
    .where(
      and(
        sql`lower(${helpVideoRewards.email}) = ${email.toLowerCase()}`,
        // A card counts in the year it was paid (decidedAt), or, while still
        // waiting, the year it was earned — so a HELD_CAP card sent in January
        // lands on January's year.
        sql`coalesce(${helpVideoRewards.decidedAt}, ${helpVideoRewards.createdAt}) >= ${yearStart(now)}`,
        inArray(helpVideoRewards.status, ["ELIGIBLE", "SENT"])
      )
    );
  return Number(row?.total ?? 0);
}

interface RewardCandidate {
  id: string;
  email: string;
  name: string;
  role: Role;
}

/**
 * Whether this person may earn cards at all right now. Platform admin is
 * excluded both as the shadow row and as their own member row: the platform
 * pays for these, and its operator must not be able to pay themselves.
 */
async function mayEarn(
  tenantId: string,
  user: RewardCandidate,
  cfg: RewardConfig
): Promise<boolean> {
  if (!cfg.enabled) return false;
  if (user.role !== "SUPERUSER") return false;
  if (user.id === PLATFORM_ADMIN_USER_ID) return false;
  const adminEmail = platformAdminEmail();
  if (adminEmail && user.email.toLowerCase().trim() === adminEmail) return false;
  const participants = await getParticipants(tenantId);
  return participants.includes(user.id);
}

/**
 * Issue every card this person's unspent views now cover. Called after each
 * completed view; returns the ids of cards created (usually none, at most one
 * unless the threshold was just lowered).
 *
 * Order matters. The views a card spends are stamped first, in a tenant-DB
 * transaction that locks this person's unspent rows (two tabs finishing at
 * once cannot both spend them), and the card row is inserted afterwards with
 * the same id. A failed insert un-stamps them. A crash between the two loses
 * that card's credit rather than paying twice — the safer way to be wrong
 * when money is involved.
 */
export async function recordEligibility(
  tenantId: string,
  user: RewardCandidate,
  now = new Date()
): Promise<string[]> {
  const cfg = await getRewardConfig();
  if (!(await mayEarn(tenantId, user, cfg))) return [];

  const holders = await slotHoldersThisYear(tenantId, now);
  if (!holders.has(user.id) && holders.size >= cfg.maxPerDistrict) return [];

  const db = await getTenantDb(tenantId);
  const created: string[] = [];

  // Bounded: a lowered threshold can make several cards due at once, but
  // never more than the videos that exist.
  for (let i = 0; i < 50; i++) {
    const rewardId = randomUUID();
    const stamped = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: helpVideoViews.id })
        .from(helpVideoViews)
        .where(
          and(
            eq(helpVideoViews.userId, user.id),
            isNotNull(helpVideoViews.completedAt),
            isNull(helpVideoViews.rewardId)
          )
        )
        .orderBy(asc(helpVideoViews.completedAt))
        .limit(cfg.threshold)
        .for("update");
      if (rows.length < cfg.threshold) return false;
      await tx
        .update(helpVideoViews)
        .set({ rewardId })
        .where(inArray(helpVideoViews.id, rows.map((r) => r.id)));
      return true;
    });
    if (!stamped) break;

    try {
      const earned = await earnedThisYearCents(user.email, now);
      const status: HelpVideoRewardStatus = overYearlyCap(earned, cfg.amountCents, cfg.annualCapCents)
        ? "HELD_CAP"
        : "ELIGIBLE";
      await getControlDb().insert(helpVideoRewards).values({
        id: rewardId,
        tenantId,
        userId: user.id,
        email: user.email,
        name: user.name,
        amountCents: cfg.amountCents,
        videosCounted: cfg.threshold,
        status,
        createdAt: now,
        updatedAt: now,
      });
      created.push(rewardId);
    } catch (err) {
      await db
        .update(helpVideoViews)
        .set({ rewardId: null })
        .where(eq(helpVideoViews.rewardId, rewardId));
      throw err;
    }
  }
  return created;
}

/** What /help shows this person. */
export async function getProgress(
  tenantId: string,
  user: RewardCandidate
): Promise<HelpVideoProgress> {
  const db = await getTenantDb(tenantId);
  const rewardable = new Set(rewardableVideoKeys());
  const views = await db
    .select({ videoKey: helpVideoViews.videoKey, rewardId: helpVideoViews.rewardId })
    .from(helpVideoViews)
    .where(and(eq(helpVideoViews.userId, user.id), isNotNull(helpVideoViews.completedAt)));

  const watchedKeys = views.map((v) => v.videoKey).filter((k) => rewardable.has(k));
  const base = { watchedKeys, totalVideos: rewardable.size };

  const cfg = await getRewardConfig();
  if (!(await mayEarn(tenantId, user, cfg))) return { ...base, reward: null };

  const cards = await getControlDb()
    .select({
      amountCents: helpVideoRewards.amountCents,
      status: helpVideoRewards.status,
      createdAt: helpVideoRewards.createdAt,
    })
    .from(helpVideoRewards)
    .where(and(eq(helpVideoRewards.tenantId, tenantId), eq(helpVideoRewards.userId, user.id)))
    .orderBy(asc(helpVideoRewards.createdAt));

  return {
    ...base,
    reward: {
      threshold: cfg.threshold,
      towardNext: views.filter((v) => rewardable.has(v.videoKey) && v.rewardId === null).length,
      remainingUnwatched: rewardable.size - watchedKeys.length,
      amountCents: cfg.amountCents,
      cards: cards.map((c) => ({
        amountCents: c.amountCents,
        status: c.status as HelpVideoRewardStatus,
        createdAt: c.createdAt.toISOString(),
      })),
    },
  };
}
