import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import { prompts } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import {
  getAllPromptsWithValues,
  invalidatePromptCache,
  PROMPT_REGISTRY,
  type PromptKey,
} from "@/ee";
import { requireFeature } from "@/lib/features-server";

export async function GET() {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const data = await getAllPromptsWithValues();
  return NextResponse.json({ data });
}

export async function PUT(request: Request) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const gate = await requireFeature("promptEditingEnabled");
  if (gate) return gate;

  let db: TenantDatabase;
  try {
    db = await getTenantDb();
  } catch {
    return NextResponse.json(
      { error: "No tenant context — navigate to your tenant's /{slug}/admin URL to save." },
      { status: 400 }
    );
  }

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { key, value } = body;

  if (!key) {
    return NextResponse.json({ error: "key is required" }, { status: 400 });
  }

  const validKeys = PROMPT_REGISTRY.map((p) => p.key);
  if (!validKeys.includes(key as PromptKey)) {
    return NextResponse.json({ error: "Invalid prompt key" }, { status: 400 });
  }

  // Update prompt text
  if (typeof value !== "string") {
    return NextResponse.json({ error: "value is required" }, { status: 400 });
  }

  if (value.trim().length === 0) {
    return NextResponse.json({ error: "Prompt value cannot be empty" }, { status: 400 });
  }

  try {
    const existing = await db.select({ id: prompts.id }).from(prompts).where(eq(prompts.key, key)).limit(1);
    if (existing.length > 0) {
      await db.update(prompts).set({ value, updatedAt: new Date() }).where(eq(prompts.key, key));
    } else {
      await db.insert(prompts).values({ key, value });
    }
  } catch (err) {
    console.error("[prompts] DB write failed:", err);
    return NextResponse.json({ error: "Failed to update prompt" }, { status: 500 });
  }

  invalidatePromptCache();

  const data = await getAllPromptsWithValues();
  return NextResponse.json({ data });
}
