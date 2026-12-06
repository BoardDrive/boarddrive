import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { getToolsVisibilityConfig } from "@/lib/tools-config";
import { proEnabled } from "@/lib/config";
import { filterTopicsForUser } from "@/lib/help/registry-server";
import type { Role } from "@/lib/types";

// GET /api/help/topics — the caller's visible slice of the help corpus.
//
// No plan gate: the corpus is the non-AI help surface and must work on DEFAULT
// and open-source deployments. Filtering runs through the same
// filterTopicsForUser() the /help page uses, so the panel and the page can
// never disagree about what a user may be told.
export async function GET() {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  const tenantId = await getTenantId().catch(() => null);
  const [tools, plan] = await Promise.all([
    getToolsVisibilityConfig(tenantId),
    getTenantPlan(),
  ]);

  try {
    const topics = await filterTopicsForUser({
      role: result.user.role as Role,
      isProEnabled: proEnabled(plan),
      tools,
    });
    return NextResponse.json({ topics });
  } catch (err) {
    console.error("[/api/help/topics] failed:", err);
    return NextResponse.json({ error: "Could not load help topics" }, { status: 500 });
  }
}
