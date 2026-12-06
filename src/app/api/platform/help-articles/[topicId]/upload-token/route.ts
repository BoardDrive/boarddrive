/**
 * POST /api/platform/help-articles/[topicId]/upload-token
 *
 * Presigned-PUT mint for a help-article video, mirroring
 * /api/storage/upload-token's use of the SDK's presigned flow (see that
 * route's header comment for why: OIDC-based, keyless, `put`-only,
 * size-capped, short-lived). Scoped to `platform/help/{topicId}/...` instead
 * of a tenant prefix — this table has no tenant.
 */
import {
  handleUploadPresigned,
  type HandleUploadPresignedBody,
} from "@vercel/blob/client";
import { issueSignedToken } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import { HELP_TOPICS } from "@/lib/help/registry";
import { assertKeyForPlatformHelp } from "@/lib/storage/paths";
import { hostedStorageConfigured } from "@/lib/storage/providers/vercel-blob";
import { hostedStorageUnavailableResponse } from "@/lib/storage/tenant";

const UPLOAD_WINDOW_MS = 60 * 60 * 1000;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ topicId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  if (!hostedStorageConfigured()) {
    return hostedStorageUnavailableResponse("Vercel Blob is not configured on this deployment, so help videos cannot be uploaded.");
  }

  const { topicId } = await params;
  if (!HELP_TOPICS.some((t) => t.id === topicId)) {
    return NextResponse.json({ error: "Unknown help topic" }, { status: 404 });
  }

  const body = (await request.json().catch(() => null)) as HandleUploadPresignedBody | null;
  if (!body) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  try {
    const json = await handleUploadPresigned({
      body,
      request,
      getSignedToken: async (pathname) => {
        assertKeyForPlatformHelp(pathname, topicId);

        const validUntil = Date.now() + UPLOAD_WINDOW_MS;
        const token = await issueSignedToken({
          pathname,
          operations: ["put"],
          maximumSizeInBytes: MAX_UPLOAD_BYTES,
          validUntil,
        });

        return {
          token,
          urlOptions: {
            maximumSizeInBytes: MAX_UPLOAD_BYTES,
            validUntil,
            addRandomSuffix: false,
            allowOverwrite: false,
          },
        };
      },
    });
    return NextResponse.json(json);
  } catch (err) {
    console.error("[/api/platform/help-articles/[topicId]/upload-token] failed:", err);
    const message = err instanceof Error ? err.message : "Could not mint upload token";
    const status = message.includes("outside this topic's") ? 403 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
