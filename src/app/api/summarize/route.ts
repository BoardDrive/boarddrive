import { NextResponse } from "next/server";

/**
 * Unbound PDF → AI summarize. Removed: it skipped meeting binding, per-file
 * consent, and filename redaction. Attach a file to an agenda item with AI
 * consent instead (`/api/drive/ingest` and related upload routes).
 */
export async function POST() {
  return NextResponse.json(
    {
      error:
        "This endpoint has been removed. Upload the file as a meeting attachment with AI consent.",
    },
    { status: 410 }
  );
}
