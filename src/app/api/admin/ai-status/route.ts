import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { aiCredentialsAvailable } from "@/lib/ai-credentials";

// GET /api/admin/ai-status — whether this deployment can reach an AI model at
// all (an API key, or the opted-in Vercel connection). The district's own AI
// switch means nothing without one, so Settings → AI Tools asks this first.
export async function GET() {
  const result = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;
  return NextResponse.json({ available: await aiCredentialsAvailable() });
}
