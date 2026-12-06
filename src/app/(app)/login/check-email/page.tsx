import Link from "next/link";
import BoardDriveFlatMark from "@/components/boarddrive-flat-mark";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Auth.js's `pages.verifyRequest` target — reached right after a self-service
 * sign-in link is emailed (see MagicLinkButton / signIn("resend") in
 * ../page.tsx). Auth.js does not pass the address back, only `provider`/`type`,
 * so this is deliberately generic rather than trying to echo it.
 */
export default function CheckEmailPage() {
  return (
    <div
      className="min-h-[80vh] flex items-center justify-center px-4"
      style={{ background: "var(--surface-warm)" }}
    >
      <div
        className="w-full max-w-sm rounded-2xl p-8 text-center"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border-light)",
          boxShadow: "var(--shadow-lg)",
        }}
      >
        <h1 className="flex items-center justify-center gap-2.5 mb-6">
          <span aria-hidden="true" className="contents">
            <BoardDriveFlatMark className="h-8 w-auto" />
          </span>
          <span
            className="font-extrabold tracking-tight leading-none"
            style={{ fontFamily: "var(--font-display)", fontSize: "1.75rem", color: "var(--primary-900)", letterSpacing: "-0.03em" }}
          >
            BoardDrive
          </span>
        </h1>
        <p style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
          If that address has an account, a sign-in link is on its way.
        </p>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
          Check your email — the link expires in 1 hour and can only be used once.
        </p>
        <Link
          href="/login"
          className="mt-6 inline-block font-medium"
          style={{ color: "var(--primary-900)", fontSize: "0.875rem" }}
        >
          Back to sign in
        </Link>
      </div>
    </div>
  );
}
