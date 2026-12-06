import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { readJson } from "@/lib/api-helpers";
import { requireAuth } from "@/lib/api-auth";
import { auth } from "@/lib/auth";
import { evictCachedMembership } from "@/lib/membership-cache";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { newPasswordProblem } from "@/lib/passwords";
import { hashNewPassword, passwordMatches } from "@/lib/passwords-server";
import {
  clearLoginFailures,
  clientIpFromHeaders,
  isLoginLocked,
  loginRateLimitKey,
  recordLoginFailure,
} from "@/lib/login-rate-limit";

/**
 * Your own password (account menu → Change password, and the forced change
 * after an admin set one).
 *
 * GET says whether you have one, and whether you must change it. PUT changes
 * it and needs the current one: a session alone is not enough to take over an
 * account's password. Only people who already sign in with a password can
 * change it here — giving a Google or emailed-link account a first password is
 * a superuser's job (Settings → Users).
 *
 * Changing it ends every session you have, this one included
 * (`passwordChangedAt`); the dialog signs you straight back in with the new one.
 */

type SelfContext =
  | { response: Response }
  | { user: { id: string; email: string }; tenantId: string };

async function selfContext(): Promise<SelfContext> {
  const result = await requireAuth();
  if ("response" in result) return { response: result.response };
  const session = await auth();
  if (session?.user?.impersonator) {
    return {
      response: NextResponse.json(
        { error: "Stop impersonating to change a password." },
        { status: 403 }
      ),
    };
  }
  if (result.user.role === "PLATFORM_ADMIN" || !result.user.tenantId) {
    return {
      response: NextResponse.json(
        { error: "The platform admin password is set in the deployment's environment." },
        { status: 400 }
      ),
    };
  }
  return { user: result.user, tenantId: result.user.tenantId };
}

export async function GET() {
  const ctx = await selfContext();
  if ("response" in ctx) return ctx.response;
  const db = await getTenantDb();
  const row = await db.query.users.findFirst({ where: eq(users.id, ctx.user.id) });
  if (!row) return NextResponse.json({ error: "User not found" }, { status: 404 });
  return NextResponse.json({
    hasPassword: !!row.passwordHash,
    mustChange: !!row.passwordHash && row.mustChangePassword,
  });
}

export async function PUT(request: Request) {
  const ctx = await selfContext();
  if ("response" in ctx) return ctx.response;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const { currentPassword, newPassword } = bodyResult.body as {
    currentPassword?: unknown;
    newPassword?: unknown;
  };
  const problem = newPasswordProblem(newPassword);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  if (typeof currentPassword !== "string" || currentPassword.length === 0) {
    return NextResponse.json({ error: "Enter your current password." }, { status: 400 });
  }
  if (currentPassword === newPassword) {
    return NextResponse.json(
      { error: "Choose a password different from your current one." },
      { status: 400 }
    );
  }

  // Wrong current passwords count toward the same lockout sign-in uses, so
  // this form is no faster a way to guess one.
  const rlKey = loginRateLimitKey(clientIpFromHeaders(await headers()), ctx.user.email);
  if (isLoginLocked(rlKey)) {
    return NextResponse.json(
      { error: "Too many attempts. Try again in 15 minutes." },
      { status: 429 }
    );
  }

  const db = await getTenantDb();
  const row = await db.query.users.findFirst({ where: eq(users.id, ctx.user.id) });
  if (!row) return NextResponse.json({ error: "User not found" }, { status: 404 });
  if (!row.passwordHash) {
    return NextResponse.json(
      { error: "You sign in with Google or an emailed link, so there is no password to change." },
      { status: 400 }
    );
  }
  if (!(await passwordMatches(currentPassword, row.passwordHash))) {
    recordLoginFailure(rlKey);
    return NextResponse.json({ error: "Your current password is not right." }, { status: 400 });
  }
  clearLoginFailures(rlKey);

  await db
    .update(users)
    .set({
      passwordHash: await hashNewPassword(newPassword as string),
      mustChangePassword: false,
      passwordChangedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(users.id, ctx.user.id));
  evictCachedMembership(ctx.tenantId, ctx.user.id);

  // The address to sign back in with: the row's primary email.
  return NextResponse.json({ ok: true, email: row.email });
}
