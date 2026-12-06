import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { platformAdminPasswordConfigured, verifyPlatformAdminPassword } from "@/lib/platform-admin-password";
import {
  clearLoginFailures,
  clientIpFromHeaders,
  isLoginLocked,
  loginRateLimitKey,
  recordLoginFailure,
} from "@/lib/login-rate-limit";
import { firstRunNeeded, runFirstSetup, validateFirstRun, type FirstRunInput } from "@/lib/setup/first-run";

/**
 * POST /api/setup — first-run setup (src/lib/setup/first-run.ts). Public, but
 * only while the install has no district, and only for someone who knows the
 * platform admin password from the host's environment variables.
 */
export async function POST(request: Request) {
  const parsed = await readJson<Partial<FirstRunInput> & { setupPassword?: unknown }>(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.body;

  try {
    if (!(await firstRunNeeded())) {
      return NextResponse.json({ error: "This installation is already set up." }, { status: 409 });
    }
  } catch (err) {
    console.error("[/api/setup] could not read the district registry:", err);
    return NextResponse.json(
      { error: "Could not reach the database. Check DATABASE_URL, then try again." },
      { status: 500 }
    );
  }
  if (!platformAdminPasswordConfigured()) {
    return NextResponse.json(
      { error: "PLATFORM_ADMIN_PASSWORD is not set in this deployment's environment variables." },
      { status: 400 }
    );
  }

  // The same throttle as sign-in, keyed to this form, so the setup password
  // cannot be guessed faster than a login password.
  const rlKey = loginRateLimitKey(clientIpFromHeaders(request.headers), "first-run-setup");
  if (isLoginLocked(rlKey)) {
    return NextResponse.json({ error: "Too many attempts. Wait a few minutes and try again." }, { status: 429 });
  }
  const setupPassword = typeof body.setupPassword === "string" ? body.setupPassword : "";
  if (!setupPassword || !(await verifyPlatformAdminPassword(setupPassword))) {
    recordLoginFailure(rlKey);
    return NextResponse.json(
      { error: "That is not the setup password (PLATFORM_ADMIN_PASSWORD)." },
      { status: 403 }
    );
  }
  clearLoginFailures(rlKey);

  const invalid = validateFirstRun(body);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  try {
    const result = await runFirstSetup(body as FirstRunInput);
    if (!result.ok) {
      console.error("[/api/setup] setup refused:", result.error);
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ status: "success", loginUrl: `/${result.slug}/login` }, { status: 201 });
  } catch (err) {
    console.error("[/api/setup] setup failed:", err);
    const detail = err instanceof Error ? err.message.slice(0, 300) : "unknown error";
    return NextResponse.json({ error: `Setup failed: ${detail}` }, { status: 500 });
  }
}
