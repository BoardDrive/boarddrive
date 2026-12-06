import { redirect } from "next/navigation";
import { Plug } from "lucide-react";
import { ConsentForm } from "./consent-form";
import { getTenantSlug } from "@/lib/tenant";
import { tenantLoginPath } from "@/lib/login-redirect";
import { authorizeParamsFrom, checkConsent } from "@/lib/mcp/consent";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * /{slug}/oauth/consent — "Claude wants to connect to BoardDrive". Reached
 * from GET /api/oauth/authorize; the proxy has already put it behind this
 * district's login. Every check is re-run by the POST it submits to.
 * See src/lib/mcp/oauth.ts.
 */

export default async function OAuthConsentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const get = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : null);
  const params = authorizeParamsFrom(get);
  const slug = await getTenantSlug();
  const check = await checkConsent(params);

  if (!check.ok && check.signIn && slug) {
    const query = new URLSearchParams(
      Object.entries(params).filter((e): e is [string, string] => typeof e[1] === "string")
    );
    redirect(tenantLoginPath(slug, `/${slug}/oauth/consent?${query}`));
  }

  return (
    <div className="mx-auto max-w-lg px-4 py-10 md:py-16">
      <div className="rounded-xl border bg-card p-6 text-card-foreground shadow-sm flex flex-col gap-4">
        {check.ok ? (
          <>
            <h1 className="flex items-center gap-2 text-xl font-semibold">
              <Plug className="size-5" strokeWidth={1.75} aria-hidden />
              {check.request.client.name} wants to connect to BoardDrive
            </h1>
            <p className="text-sm text-muted-foreground">
              Signed in as {check.user.name} ({check.user.email}).
            </p>
            <div className="text-sm space-y-2">
              <p>If you allow it, {check.request.client.name} can:</p>
              <ul className="list-disc pl-5 space-y-1">
                <li>
                  Read the public parts of the agendas you can open in BoardDrive, including drafts
                  and agendas in review if you can see them.
                </li>
                <li>
                  Ask BoardDrive to phone the number saved on your account about a meeting, if phone
                  briefings are on for you.
                </li>
              </ul>
              <p>
                It cannot see closed session, private items or attachments, or board-only notes and
                summaries, and it cannot change anything. Published agendas are shared as the public sees
                them; in drafts and agendas in review, names of people other than board members and staff
                are removed. What it keeps is governed by your account with that service.
              </p>
              <p className="text-muted-foreground">
                You will be sent back to {new URL(check.request.redirectUri).hostname}. You can remove
                this connection at any time from <strong>Connect AI assistant</strong> in your account
                menu.
              </p>
            </div>
            <ConsentForm
              action={`/${slug}/api/oauth/consent`}
              fields={Object.entries(params).filter((e): e is [string, string] => typeof e[1] === "string")}
            />
          </>
        ) : (
          <>
            <h1 className="text-xl font-semibold">Can&apos;t connect this assistant</h1>
            <p className="text-sm">{check.message}</p>
          </>
        )}
      </div>
    </div>
  );
}
