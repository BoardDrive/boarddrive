/**
 * GET /api/policies/documents/[documentId]/file
 *
 * Streams a policy manual's PDF from hosted storage through this origin, so the
 * slide-out viewer loads a same-origin URL and `#page=N` deep links work.
 *
 * Unlike the attachment file proxy, this has no public path: policy manuals are
 * internal governance material, so every request goes through the same
 * authenticated + Pro-gated guard the rest of the library uses. That is also
 * why the bytes are proxied rather than handed over as a signed URL — a signed
 * URL is a bearer token for its whole lifetime, and turning the Library off
 * would not revoke one already issued.
 */
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { policyDocuments } from "@/lib/db/schema";
import { getTenantId } from "@/lib/tenant";
import { requirePolicyReader } from "@/lib/policies/guard";
import { serveStoredFile, storedRefFromRow } from "@/lib/storage/files";
import { hostedStorageUnavailableResponse, missingTenantResponse } from "@/lib/storage/tenant";
import { HostedStorageUnavailableError } from "@/lib/storage/types";

const TAG = "[/api/policies/documents/[documentId]/file]";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  const result = await requirePolicyReader();
  if ("response" in result) return result.response;
  const { db } = result.ctx;
  const { documentId } = await params;

  const document = await db.query.policyDocuments.findFirst({
    where: eq(policyDocuments.id, documentId),
  });
  if (!document) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();

  try {
    const ref = storedRefFromRow(document, tenantId);
    if (!ref) {
      console.error(`${TAG} document ${documentId} has no stored file`);
      return Response.json({ error: "Failed to retrieve file" }, { status: 502 });
    }

    const isDownload = request.nextUrl.searchParams.get("download") === "1";
    const asciiFallback = document.fileName
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\]/g, "_");
    const disposition = `${isDownload ? "attachment" : "inline"}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(document.fileName)}`;

    return await serveStoredFile({
      request,
      ref,
      tenantId,
      fileSize: document.fileSize,
      contentType: document.mimeType,
      disposition,
      cacheControl: "private, max-age=3600",
      // pdf.js fires dozens of Range requests per view; without this each one
      // costs a metadata round trip. Sound here because a manual's object is
      // written once under a key that is never reused, so the recorded size
      // cannot go stale.
      immutableSize: true,
    });
  } catch (err) {
    if (err instanceof HostedStorageUnavailableError) return hostedStorageUnavailableResponse();
    console.error(`${TAG} failed to serve ${documentId}:`, err);
    return Response.json({ error: "Failed to retrieve file" }, { status: 502 });
  }
}
