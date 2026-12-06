/**
 * May this person ask about this file? The viewer calls this when a file opens
 * (no file read) to decide whether to draw the Ask button, and again with
 * `?pages=1` when the Ask tab first opens, to read the file and say how many
 * pages it can answer from. Sends nothing to a model either way.
 *
 *   { status: "hidden" }                       → draw no Ask button
 *   { status: "unavailable", reason }          → the tab explains why
 *   { status: "available", totalPages?, … }    → ask away
 */
import { NextRequest, NextResponse } from "next/server";
import { documentAskStatus } from "@/ee";
import { askGate, notFound, type Unavailable } from "../_gate";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> }
) {
  const { attachmentId } = await params;
  const g = await askGate(attachmentId);
  if (g.kind === "not-found") return notFound();
  if (g.kind === "hidden") return NextResponse.json({ status: "hidden" });
  if (g.kind === "unavailable") return NextResponse.json({ status: "unavailable", reason: g.reason });

  if (request.nextUrl.searchParams.get("pages") !== "1") {
    return NextResponse.json({ status: "available" });
  }
  try {
    const status = await documentAskStatus(g.tenantId, g.file.id);
    if (status.readablePages === 0) {
      return NextResponse.json({ status: "unavailable", reason: "no-text" satisfies Unavailable });
    }
    return NextResponse.json({ status: "available", ...status });
  } catch (err) {
    console.error("[/api/attachments/ask] reading pages failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "This file couldn't be read just now." }, { status: 502 });
  }
}

