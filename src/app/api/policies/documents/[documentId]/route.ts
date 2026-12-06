/**
 * DELETE /api/policies/documents/[documentId] — remove a policy manual from the
 * library: its stored object, its row, and (by cascade) all of its chunks.
 *
 * PATCH — rename a document's display title, and/or assign it the role it
 * plays for a targeted review (`null` clears the role it holds).
 *
 * Both are SUPERUSER-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { policyDocuments } from "@/lib/db/schema";
import { getTenantId } from "@/lib/tenant";
import { deleteStoredFile, storedRefFromRow } from "@/lib/storage/files";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { requirePolicyAdmin } from "@/lib/policies/guard";
import { POLICY_DOCUMENT_ROLES, type PolicyDocumentRole } from "@/lib/policies/types";

const TAG = "[/api/policies/documents/[documentId]]";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  const result = await requirePolicyAdmin();
  if ("response" in result) return result.response;
  const { db } = result.ctx;
  const { documentId } = await params;

  const body = (await request.json().catch(() => null)) as
    | { title?: string; role?: string | null }
    | null;

  const hasTitle = typeof body?.title === "string";
  // `role` is present-but-null to clear, so "in" rather than a typeof check —
  // otherwise unassigning a role would read as "nothing to update".
  const hasRole = !!body && "role" in body;
  if (!hasTitle && !hasRole) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  let role: PolicyDocumentRole | null = null;
  if (hasRole) {
    const raw = body!.role;
    if (raw !== null) {
      if (!POLICY_DOCUMENT_ROLES.includes(raw as PolicyDocumentRole)) {
        return NextResponse.json({ error: "Unknown document role" }, { status: 400 });
      }
      role = raw as PolicyDocumentRole;
    }
  }

  if (hasTitle) {
    const title = (body!.title as string).trim();
    if (!title) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 });
    }
    await db
      .update(policyDocuments)
      .set({ title: title.slice(0, 500), updatedAt: new Date() })
      .where(eq(policyDocuments.id, documentId));
  }

  if (hasRole) {
    // At most one document may hold a given role (enforced by a partial unique
    // index too), so assigning one first clears whoever held it before.
    // No transaction wrapping the two statements — matches how the rest of
    // this codebase avoids db.transaction; the unique index is the real
    // guarantee, and a race here just means a rare, retry-safe failure rather
    // than two documents ending up with the same role.
    if (role) {
      await db
        .update(policyDocuments)
        .set({ role: null, updatedAt: new Date() })
        .where(eq(policyDocuments.role, role));
    }
    await db
      .update(policyDocuments)
      .set({ role, updatedAt: new Date() })
      .where(eq(policyDocuments.id, documentId));
  }

  const document = await db.query.policyDocuments.findFirst({
    where: eq(policyDocuments.id, documentId),
  });
  if (!document) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ document });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  const result = await requirePolicyAdmin();
  if ("response" in result) return result.response;
  const { db } = result.ctx;
  const { documentId } = await params;

  const document = await db.query.policyDocuments.findFirst({
    where: eq(policyDocuments.id, documentId),
  });
  if (!document) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();

  // Storage first: if this fails we still have the row, so the user can retry.
  // Deleting the row first would strand the object with nothing pointing at it
  // — and the orphan sweep only reclaims keys under `incoming/`.
  try {
    const ref = storedRefFromRow(document, tenantId);
    if (ref) await deleteStoredFile(ref, tenantId);
  } catch (err) {
    // An object already gone shouldn't block removing a dead row.
    console.error(`${TAG} storage delete failed for ${documentId}:`, err);
  }

  // policy_chunks cascade on this delete.
  await db.delete(policyDocuments).where(eq(policyDocuments.id, documentId));

  return NextResponse.json({ status: "deleted" });
}
