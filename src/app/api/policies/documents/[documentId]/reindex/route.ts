/**
 * POST /api/policies/documents/[documentId]/reindex
 *
 * Re-run indexing for a manual — after an ERROR (a missing Voyage key, OCR
 * disabled on a scanned file), or after the tenant's heading-parse prompt was
 * tuned. The workflow replaces this document's chunks wholesale, so a reindex
 * is safe to run repeatedly.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { policyDocuments } from "@/lib/db/schema";
import { startPolicyIndex } from "@/ee";
import { getTenantId } from "@/lib/tenant";
import { requirePolicyAdmin } from "@/lib/policies/guard";

const TAG = "[/api/policies/documents/[documentId]/reindex]";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  const result = await requirePolicyAdmin();
  if ("response" in result) return result.response;
  const { db, user } = result.ctx;
  const { documentId } = await params;

  const document = await db.query.policyDocuments.findFirst({
    where: eq(policyDocuments.id, documentId),
  });
  if (!document) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (document.status === "PROCESSING") {
    return NextResponse.json(
      { error: "This document is already being indexed." },
      { status: 409 }
    );
  }

  // The workflow runs after this request ends, so it cannot read the tenant
  // from headers — it needs an explicit id. Checked before the row is moved to
  // PENDING, so a missing tenant can't strand a document in a queued state that
  // nothing will ever pick up.
  const tenantId = user.tenantId ?? (await getTenantId());
  if (!tenantId) {
    return NextResponse.json(
      { error: "Tenant context is missing. Reload the page and try again." },
      { status: 400 }
    );
  }

  await db
    .update(policyDocuments)
    .set({ status: "PENDING", errorMessage: null, updatedAt: new Date() })
    .where(eq(policyDocuments.id, documentId));

  try {
    await startPolicyIndex({ documentId, tenantId });
  } catch (err) {
    console.error(`${TAG} failed to start indexing for ${documentId}:`, err);
    await db
      .update(policyDocuments)
      .set({
        status: "ERROR",
        errorMessage: "Indexing could not be started. Please try again.",
        updatedAt: new Date(),
      })
      .where(eq(policyDocuments.id, documentId));
    return NextResponse.json(
      { error: "Could not start indexing. Please try again." },
      { status: 502 }
    );
  }

  return NextResponse.json({ status: "started" });
}
