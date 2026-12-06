import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { helpQuestions } from "@/lib/db/schema";
import type { Role } from "@/lib/types";

/**
 * Per-user daily cap on help questions. Each one is a provider call, so this
 * bounds spend per person per day. Distinct from the proxy's rate limiter,
 * which is per-IP and per-minute: that stops a burst, this stops a bill.
 */
export const HELP_QUESTIONS_PER_DAY = 50;

/**
 * How long asked questions are kept. These are user-typed and live in the
 * tenant database, so they expire rather than accumulate — long enough for the
 * monthly insights view to be useful, short enough to bound the exposure if
 * someone pastes something they shouldn't into the box.
 */
export const HELP_QUESTION_RETENTION_DAYS = 90;

function startOfTodayUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Questions this user has asked since midnight UTC. */
export async function countQuestionsToday(userId: string): Promise<number> {
  const db = await getTenantDb();
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(helpQuestions)
    .where(and(eq(helpQuestions.userId, userId), gte(helpQuestions.createdAt, startOfTodayUtc())));
  return row?.value ?? 0;
}

export async function logQuestion(args: {
  userId: string;
  role: Role;
  question: string;
  route?: string | null;
  citedTopicIds: string[];
  answered: boolean;
}): Promise<void> {
  const db = await getTenantDb();
  await db.insert(helpQuestions).values({
    userId: args.userId,
    role: args.role,
    question: args.question,
    route: args.route ?? null,
    citedTopicIds: args.citedTopicIds.join(",") || null,
    answered: args.answered,
  });
}

/**
 * Deletes rows past the retention window. Called opportunistically after a
 * write rather than on a schedule — the volume is low enough that a cron job
 * would be more moving parts than the problem deserves, and a district that
 * stops asking questions has nothing left to prune.
 */
export async function pruneOldQuestions(): Promise<void> {
  const db = await getTenantDb();
  const cutoff = new Date(Date.now() - HELP_QUESTION_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  await db.delete(helpQuestions).where(lt(helpQuestions.createdAt, cutoff));
}

export interface HelpInsightRow {
  question: string;
  askedAt: Date;
  role: string;
  route: string | null;
  answered: boolean;
}

/** Recent questions, newest first — the raw feed behind the insights page. */
export async function recentQuestions(limit = 100): Promise<HelpInsightRow[]> {
  const db = await getTenantDb();
  const rows = await db
    .select({
      question: helpQuestions.question,
      askedAt: helpQuestions.createdAt,
      role: helpQuestions.role,
      route: helpQuestions.route,
      answered: helpQuestions.answered,
    })
    .from(helpQuestions)
    .orderBy(desc(helpQuestions.createdAt))
    .limit(limit);
  return rows;
}

export interface HelpInsightSummary {
  total: number;
  unanswered: number;
  /** Distinct people asking — a handful of users asking a lot reads very
   *  differently from everyone asking once. */
  askers: number;
}

export async function questionSummary(): Promise<HelpInsightSummary> {
  const db = await getTenantDb();
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      unanswered: sql<number>`count(*) filter (where ${helpQuestions.answered} = false)::int`,
      askers: sql<number>`count(distinct ${helpQuestions.userId})::int`,
    })
    .from(helpQuestions);
  return { total: row?.total ?? 0, unanswered: row?.unanswered ?? 0, askers: row?.askers ?? 0 };
}
