import { NextRequest, NextResponse } from "next/server";
import { getTenantId } from "@/lib/tenant";
import { getTenantSetting } from "@/lib/settings";
import { brandLogoVersion, parseImageDataUrl } from "@/lib/brand-logo";

// GET /api/config/brand-logo?v=<hash> — the district logo as an image.
//
// Public, like the rest of /api/config/: the logo is already on the district's
// public login page and agenda viewer. The URL AppShell hands out carries the
// image's hash, so a matching request may be cached for good; any other `v`
// (a page rendered before the logo changed) gets the current image, uncached.
export async function GET(request: NextRequest) {
  const tenantId = await getTenantId().catch(() => null);
  const value = tenantId ? await getTenantSetting("brandLogo", tenantId).catch(() => null) : null;
  const image = value ? parseImageDataUrl(value) : null;
  if (!value || !image) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const current = request.nextUrl.searchParams.get("v") === brandLogoVersion(value);
  return new NextResponse(new Uint8Array(image.bytes), {
    headers: {
      "Content-Type": image.mime,
      "Cache-Control": current ? "public, max-age=31536000, immutable" : "no-cache",
      // An SVG data URL would otherwise run as a document from this origin.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
