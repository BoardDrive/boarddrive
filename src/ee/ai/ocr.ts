import { getPlatformSetting } from "@/lib/settings";
import { getCloudPlatformAuth } from "@/lib/google/credentials";
import { trimPdfForAi } from "@/lib/pdf/trim";

const OCR_TIMEOUT_MS = 30_000;

interface DocumentAiResponse {
  document?: {
    text?: string;
  };
}

/**
 * OCR a PDF via Google Cloud Document AI's Document OCR processor.
 * Returns extracted text or null if OCR is disabled, unconfigured, or fails.
 * Soft-fails so callers can fall back to whatever they had.
 *
 * The buffer is trimmed to `maxPages` before upload — Document AI sync has a
 * 20 MB / 30-page request limit and OCR is billed per page.
 */
export async function ocrPdfWithDocumentAI(
  pdfBuffer: Buffer,
  maxPages: number
): Promise<string | null> {
  const enabled = await getPlatformSetting("ocrEnabled");
  if (enabled !== "true") return null;

  const projectId = await getPlatformSetting("gcpProjectId");
  const processorId = await getPlatformSetting("documentAiProcessorId");
  const location = (await getPlatformSetting("documentAiLocation")) || "us";

  if (!projectId || !processorId) {
    console.warn("[ocr] gcpProjectId or documentAiProcessorId not set, skipping OCR");
    return null;
  }

  const auth = await getCloudPlatformAuth();
  if (!auth) {
    console.warn("[ocr] service account not configured, skipping OCR");
    return null;
  }

  const trimmed = await trimPdfForAi(pdfBuffer, maxPages);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OCR_TIMEOUT_MS);
  const startedAt = Date.now();

  try {
    const accessToken = await auth.getAccessToken();
    if (!accessToken) {
      console.warn("[ocr] no access token, skipping OCR");
      return null;
    }

    const url = `https://${location}-documentai.googleapis.com/v1/projects/${projectId}/locations/${location}/processors/${processorId}:process`;
    const body = {
      rawDocument: {
        content: trimmed.toString("base64"),
        mimeType: "application/pdf",
      },
    };

    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "<no body>");
      console.error(`[ocr] Document AI returned ${res.status}:`, errBody);
      return null;
    }

    const json = (await res.json()) as DocumentAiResponse;
    const text = json.document?.text;
    if (typeof text !== "string" || text.length === 0) {
      console.warn("[ocr] Document AI returned no text");
      return null;
    }
    console.log(
      `[ocr] Document AI extracted ${text.length} chars in ${Date.now() - startedAt}ms`
    );
    return text;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      console.error("[ocr] Document AI timed out");
    } else {
      console.error("[ocr] Document AI failed:", err);
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}
