import { redirect } from "next/navigation";
import { getAuthUser } from "@/lib/api-auth";
import { getTenantSlug } from "@/lib/tenant";
import { Role } from "@/lib/types";
import { recentQuestions, questionSummary, HELP_QUESTION_RETENTION_DAYS } from "@/lib/help/questions";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Help insights — BoardDrive" };

const ALLOWED: Role[] = ["PLATFORM_ADMIN", "SUPERUSER"];

function formatWhen(d: Date): string {
  return new Date(d).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * What people asked the help assistant.
 *
 * Every question is somewhere a person could not find something, so this is
 * less a usage report than a list of candidates for UI work. The unanswered
 * count is the sharper signal: those are questions the guides do not cover.
 */
export default async function HelpInsightsPage() {
  // getAuthUser() rather than the session: the JWT role is cached for
  // ROLE_REFRESH_TTL_MS, which would leave this page readable by someone
  // demoted within the last hour.
  const [user, tenantSlug] = await Promise.all([getAuthUser(), getTenantSlug()]);
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const role = (user?.role ?? "PUBLIC") as Role;

  if (!user) redirect(`${prefix}/login`);
  if (!ALLOWED.includes(role)) redirect(`${prefix}/dashboard`);

  const [summary, rows] = await Promise.all([questionSummary(), recentQuestions(100)]);

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 md:py-12">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Help insights</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          What your staff asked the help assistant. Questions are kept for{" "}
          {HELP_QUESTION_RETENTION_DAYS} days, then deleted.
        </p>
      </header>

      <div className="mb-8 grid grid-cols-3 gap-3">
        {[
          { label: "Questions asked", value: summary.total },
          { label: "People asking", value: summary.askers },
          { label: "Not covered", value: summary.unanswered },
        ].map((stat) => (
          <div key={stat.label} className="rounded-lg border border-border bg-card px-4 py-3">
            <div className="text-2xl font-semibold text-foreground">{stat.value}</div>
            <div className="mt-0.5 text-xs text-muted-foreground">{stat.label}</div>
          </div>
        ))}
      </div>

      {summary.unanswered > 0 && (
        <p className="mb-6 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          <strong className="font-semibold text-foreground">{summary.unanswered}</strong> question
          {summary.unanswered === 1 ? " was" : "s were"} not covered by the guides. Those are the
          gaps worth writing up — or the features worth making easier to find.
        </p>
      )}

      {rows.length === 0 ? (
        <p className="rounded-lg border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
          No questions yet. They&apos;ll appear here once your staff start using the help panel.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Question</th>
                <th className="px-4 py-2.5 font-semibold">Role</th>
                <th className="px-4 py-2.5 font-semibold">Where</th>
                <th className="px-4 py-2.5 font-semibold">When</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-b border-border last:border-0">
                  <td className="px-4 py-2.5 text-foreground">
                    {row.question}
                    {!row.answered && (
                      <span className="ml-2 rounded-full bg-warning-bg px-2 py-0.5 text-xs text-warning">
                        not covered
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">{row.role}</td>
                  <td className="px-4 py-2.5 text-muted-foreground">{row.route ?? "—"}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">
                    {formatWhen(row.askedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
