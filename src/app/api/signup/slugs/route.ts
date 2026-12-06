/**
 * POST /api/signup/slugs — three available web addresses for a district name,
 * plus a verdict on one the user typed.
 *
 * Availability is resolved here rather than in the browser because the
 * registry is the only thing that knows, and a suggestion that turns out to be
 * taken at the last step wastes the one decision in this wizard that cannot be
 * changed afterwards.
 */
import { NextRequest, NextResponse } from "next/server";
import { inArray } from "drizzle-orm";
import { isMultiTenant } from "@/lib/deployment";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { SIGNUP_COOKIE, decodeSignupIdentity } from "@/lib/signup/identity";
import { disambiguateSlug, sanitizeSlug, slugCandidates, slugShapeError } from "@/lib/signup/slug";
import { SIGNUP_ATTEMPT_LIMIT, clientIp, signupRateLimited } from "@/lib/signup/rate-limit";

/** Slugs from this list that already exist in the registry. */
async function takenAmong(candidates: string[]): Promise<Set<string>> {
  if (candidates.length === 0) return new Set();
  const rows = await getControlDb()
    .select({ slug: tenants.slug })
    .from(tenants)
    .where(inArray(tenants.slug, candidates));
  return new Set(rows.map((r) => r.slug));
}

export async function POST(request: NextRequest) {
  if (!isMultiTenant()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  // Identity required: this reads the registry, and an unauthenticated caller
  // could otherwise enumerate which district slugs exist.
  const identity = decodeSignupIdentity(request.cookies.get(SIGNUP_COOKIE)?.value);
  if (!identity) {
    return NextResponse.json({ error: "Sign in with Google to continue." }, { status: 401 });
  }
  if (signupRateLimited(`${clientIp(request.headers)}:slugs`, SIGNUP_ATTEMPT_LIMIT)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const body = await request.json().catch(() => null);
  const districtName = typeof body?.districtName === "string" ? body.districtName.trim() : "";
  const custom = typeof body?.custom === "string" ? body.custom.trim() : "";

  if (!districtName) {
    return NextResponse.json({ error: "Enter your organization's name." }, { status: 400 });
  }
  if (districtName.length > 255) {
    return NextResponse.json({ error: "Organization name is too long." }, { status: 400 });
  }

  const candidates = slugCandidates(districtName);
  // Check the plain candidates AND the suffixed forms they could fall back to,
  // in one query rather than one per candidate.
  const probe = new Set<string>(candidates);
  for (const c of candidates) {
    for (let n = 2; n < 6; n++) probe.add(`${c}-${n}`);
  }
  if (custom) {
    const normalized = sanitizeSlug(custom);
    if (normalized) probe.add(normalized);
  }
  const taken = await takenAmong([...probe]);

  const suggestions: string[] = [];
  for (const candidate of candidates) {
    const resolved = disambiguateSlug(candidate, taken);
    if (resolved && !suggestions.includes(resolved)) suggestions.push(resolved);
  }

  let customVerdict: { slug: string; available: boolean; error: string | null } | null = null;
  if (custom) {
    const normalized = sanitizeSlug(custom);
    if (!normalized) {
      customVerdict = {
        slug: custom,
        available: false,
        error: "Use lowercase letters, numbers and hyphens.",
      };
    } else {
      const shape = slugShapeError(normalized);
      customVerdict = {
        slug: normalized,
        available: !shape && !taken.has(normalized),
        error: shape ?? (taken.has(normalized) ? "That address is already taken." : null),
      };
    }
  }

  return NextResponse.json({ suggestions, custom: customVerdict });
}
