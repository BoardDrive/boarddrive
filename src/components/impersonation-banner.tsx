import StopImpersonatingButton from "./stop-impersonating-button";
import { IMPERSONATION_BANNER_HEIGHT } from "@/lib/banners";

/**
 * "You are seeing this app as someone else."
 *
 * In normal document flow, not fixed: it pushes the page down instead of
 * covering the top of it. The fixed chrome (sidebar, mobile header, docked
 * panels) clears it via `--banner-offset`, which AppShell publishes — see
 * src/lib/banners.ts. `sticky` keeps it visible while the page scrolls without
 * taking it out of flow.
 *
 * AppShell decides whether this renders, and does not render it for the one
 * overlay that is not someone else: the platform admin working in their own
 * district, where the account dropdown's "Platform Admin" entry says the same
 * without a bar across the top of every page.
 */
export default function ImpersonationBanner({
  targetName,
  actorLabel,
  returnPath,
}: {
  /** Who the session currently appears to be. */
  targetName: string;
  /** Who is really driving it. */
  actorLabel: string;
  returnPath: string;
}) {
  return (
    <div
      style={{
        position: "sticky",
        top: 0,
        zIndex: 10000,
        height: IMPERSONATION_BANNER_HEIGHT,
        background: "#dc2626",
        color: "white",
        padding: "0 16px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: "12px",
        fontSize: "0.875rem",
        fontWeight: 600,
        boxShadow: "0 1px 3px rgba(0,0,0,0.2)",
      }}
      role="status"
      aria-live="polite"
    >
      <span>
        Impersonating <strong>{targetName}</strong> as {actorLabel}
      </span>
      <StopImpersonatingButton returnPath={returnPath} />
    </div>
  );
}
