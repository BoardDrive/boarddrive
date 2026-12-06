"use client";

import { useEffect, useState } from "react";
import { ArrowUpCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRole } from "@/lib/role-context";
import type { ReleaseStatus } from "@/lib/release-check";

const DISMISS_KEY = "bd-update-dismissed";

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

/**
 * "A newer BoardDrive is available" — shown to superusers (and the platform
 * admin) on a district's own copy when the public repository has a newer
 * release. Renders nothing on the hosted service, when GitHub cannot be read,
 * or once this browser has dismissed that particular version.
 */
export default function UpdateAvailableNotice({ className }: { className?: string }) {
  const { role, tenantSlug } = useRole();
  const allowed = role === "SUPERUSER" || role === "PLATFORM_ADMIN";
  const [status, setStatus] = useState<Extract<ReleaseStatus, { selfHosted: true }> | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!allowed) return;
    const prefix = tenantSlug && role !== "PLATFORM_ADMIN" ? `/${tenantSlug}` : "";
    let cancelled = false;
    fetch(`${prefix}/api/admin/release-status`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: ReleaseStatus | null) => {
        if (cancelled || !body || !body.selfHosted || !body.updateAvailable) return;
        if (readDismissed() === body.latest) return;
        setStatus(body);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [allowed, role, tenantSlug]);

  if (!status || dismissed) return null;

  const dismiss = () => {
    try {
      if (status.latest) window.localStorage.setItem(DISMISS_KEY, status.latest);
    } catch {
      // Private window: it just comes back next visit.
    }
    setDismissed(true);
  };

  return (
    <section
      aria-labelledby="update-available-heading"
      className={`rounded-xl border border-primary-200 bg-primary-50 p-4 flex items-start gap-3 ${className ?? ""}`}
    >
      <ArrowUpCircle className="size-5 shrink-0 mt-0.5" style={{ color: "var(--primary-700)" }} aria-hidden />
      <div className="flex-1 min-w-0">
        <h2 id="update-available-heading" className="font-semibold" style={{ color: "var(--text)" }}>
          A newer version of BoardDrive is available
        </h2>
        <p className="mt-1" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
          You have {status.current}; the latest is {status.latest}.{" "}
          {status.updateUrl
            ? "Open the Update BoardDrive action in your GitHub copy and click Run workflow. Vercel redeploys on its own when it finishes."
            : "In your GitHub copy of BoardDrive, open Actions → Update BoardDrive → Run workflow. Vercel redeploys on its own when it finishes."}
        </p>
        {status.updateUrl && (
          <Button asChild size="sm" className="mt-3">
            <a href={status.updateUrl} target="_blank" rel="noopener noreferrer">
              Open Update BoardDrive
            </a>
          </Button>
        )}
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss until the next version"
        className="shrink-0 rounded-md p-1 hover:bg-primary-100"
      >
        <X className="size-4" aria-hidden />
      </button>
    </section>
  );
}
