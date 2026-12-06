import { auth } from "@/lib/auth";
import { getAuthUser } from "@/lib/api-auth";
import { redirect } from "next/navigation";
import PlatformNav from "./platform-nav";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export default async function PlatformLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // getAuthUser() resolves PLATFORM_ADMIN the same way the API routes do, so
  // the shell and the endpoints behind it can never disagree about who is
  // allowed in.
  const [user, session] = await Promise.all([getAuthUser(), auth()]);
  if (!user) redirect("/login");
  if (user.role !== "PLATFORM_ADMIN") redirect("/dashboard");

  const dbUrl = process.env.DATABASE_URL ?? "";
  let dbLabel = "";
  if (dbUrl) {
    try {
      const u = new URL(dbUrl);
      const dbName = u.pathname.replace(/^\//, "");
      const host = u.hostname;
      // For Neon, show the endpoint ID (ep-xxx) which encodes the branch
      const endpoint = host.split(".")[0];
      dbLabel = endpoint && endpoint !== dbName ? `${dbName} · ${endpoint}` : dbName;
    } catch {
      dbLabel = dbUrl;
    }
  }

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        overflow: "hidden",
        background: "var(--surface-warm, #fafaf9)",
      }}
    >
      <PlatformNav
        user={{
          name: user.name,
          email: user.email,
          // Avatar only — the session carries the profile image, which
          // AuthenticatedUser does not model.
          image: session?.user?.image ?? null,
        }}
        dbName={dbLabel}
      />
      <main
        className="pt-14 md:pt-0"
        style={{
          flex: 1,
          overflow: "auto",
          background: "var(--surface-warm, #fafaf9)",
        }}
      >
        {children}
      </main>
    </div>
  );
}
