import { NextResponse } from "next/server";
import { getTenantDb, type TenantDatabase } from "./db/tenant-db";
import { meetings } from "./db/schema";
import { eq } from "drizzle-orm";
import { requireRole, type AuthenticatedUser } from "./api-auth";
import type { Role } from "./types";

export async function requireMeetingAccess(
  meetingId: string,
  ...roles: Role[]
): Promise<
  | { user: AuthenticatedUser; meeting: typeof meetings.$inferSelect }
  | { response: NextResponse }
> {
  const result = await requireRole(...roles);
  if ("response" in result) return result;

  const db = await getTenantDb();
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
  });

  if (!meeting) {
    return { response: NextResponse.json({ error: "Meeting not found" }, { status: 404 }) };
  }

  return { user: result.user, meeting };
}

/**
 * Parses a JSON request body, answering 400 for a malformed or missing one.
 *
 * A bare `await request.json()` throws on bad input, which surfaces as a 500
 * (or an uncaught error) for what is the caller's mistake. Same shape as the
 * auth helpers: check `"response" in result` and return it.
 *
 * The body is typed `any` by default, exactly as `request.json()` is; routes
 * still validate every field they read.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJson<T = any>(
  request: Request,
): Promise<{ body: T } | { response: NextResponse }> {
  try {
    return { body: (await request.json()) as T };
  } catch {
    return { response: NextResponse.json({ error: "Invalid JSON" }, { status: 400 }) };
  }
}

type MeetingColumns = Partial<Record<keyof typeof meetings.$inferSelect, true>>;

/**
 * Looks a meeting up by id in the tenant database the caller already opened,
 * answering the standard 404 when it does not exist. `columns` selects what
 * the route needs, typed through to the result.
 */
export async function findMeeting<C extends MeetingColumns>(
  db: TenantDatabase,
  id: string,
  columns: C,
) {
  return foundOr404(await db.query.meetings.findFirst({ where: eq(meetings.id, id), columns }));
}

// A named union (rather than two inferred object literals) so that
// `"response" in result` narrows: inferred literals each get the other's key
// as an optional `undefined`, which defeats the check.
function foundOr404<T>(meeting: T | undefined): { meeting: T } | { response: NextResponse } {
  if (!meeting) {
    return { response: NextResponse.json({ error: "Meeting not found" }, { status: 404 }) };
  }
  return { meeting };
}
