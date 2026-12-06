import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { prompts } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { invalidatePromptCache } from "@/ee";
import { requireFeature } from "@/lib/features-server";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ key: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const gate = await requireFeature("promptEditingEnabled");
  if (gate) return gate;

  const { key } = await params;
  const db = await getTenantDb();

  await db.delete(prompts).where(eq(prompts.key, key));
  invalidatePromptCache();

  return NextResponse.json({ success: true });
}
