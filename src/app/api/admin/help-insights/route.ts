import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { recentQuestions, questionSummary, HELP_QUESTION_RETENTION_DAYS } from "@/lib/help/questions";

/**
 * Snapshot for the settings-modal Help Insights panel (and anything else that
 * wants the same numbers without an RSC round trip).
 */
export async function GET() {
  const result = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  try {
    const [summary, rows] = await Promise.all([questionSummary(), recentQuestions(100)]);
    return NextResponse.json({
      data: {
        retentionDays: HELP_QUESTION_RETENTION_DAYS,
        summary,
        rows: rows.map((row) => ({
          question: row.question,
          role: row.role,
          route: row.route,
          answered: row.answered,
          askedAt: row.askedAt instanceof Date ? row.askedAt.toISOString() : String(row.askedAt),
        })),
      },
    });
  } catch (err) {
    console.error("[/api/admin/help-insights] failed:", err);
    return NextResponse.json({ error: "Failed to load help insights" }, { status: 500 });
  }
}
