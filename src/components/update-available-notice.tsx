"use client";

import { useEffect, useState } from "react";
import { ArrowUpCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRole } from "@/lib/role-context";
import type { ReleaseStatus } from "@/lib/release-check";

const DISMISS_KEY = "bd-update-dismissed";
// Set once the person says the updater is in their repository. The app cannot
// see that for itself (the repository may be private), so it asks once.
const SETUP_DONE_KEY = "bd-updater-added";

function readKey(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeKey(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private window: it just comes back next visit.
  }
}

/**
 * Keeping a district's own copy up to date, shown to superusers (and the
 * platform admin). Renders nothing on the hosted service.
 *
 * - "A newer BoardDrive is available" when the public repository has a newer
 *   release, until this browser dismisses that version.
 * - Otherwise, once: "Turn on automatic updates". Vercel's Deploy button copies
 *   the repository without its .github/workflows folder, so a fresh install has
 *   no Update BoardDrive action; the link opens GitHub's new-file page with it
 *   filled in.
 */
export default function UpdateAvailableNotice({ className }: { className?: string }) {
  const { role, tenantSlug } = useRole();
  const allowed = role === "SUPERUSER" || role === "PLATFORM_ADMIN";
  const [status, setStatus] = useState<Extract<ReleaseStatus, { selfHosted: true }> | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [mode, setMode] = useState<"update" | "setup" | null>(null);

  useEffect(() => {
    if (!allowed) return;
    const prefix = tenantSlug && role !== "PLATFORM_ADMIN" ? `/${tenantSlug}` : "";
    let cancelled = false;
    fetch(`${prefix}/api/admin/release-status`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: ReleaseStatus | null) => {
        if (cancelled || !body || !body.selfHosted) return;
        if (body.updateAvailable && readKey(DISMISS_KEY) !== body.latest) {
          setStatus(body);
          setMode("update");
        } else if (body.setupUrl && !readKey(SETUP_DONE_KEY)) {
          setStatus(body);
          setMode("setup");
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [allowed, role, tenantSlug]);

  if (!status || !mode || dismissed) return null;

  const dismiss = () => {
    if (mode === "update" && status.latest) writeKey(DISMISS_KEY, status.latest);
    if (mode === "setup") writeKey(SETUP_DONE_KEY, "1");
    setDismissed(true);
  };

  if (mode === "setup" && status.setupUrl) {
    return (
      <section
        aria-labelledby="updater-setup-heading"
        className={`rounded-xl border border-primary-200 bg-primary-50 p-4 flex items-start gap-3 ${className ?? ""}`}
      >
        <ArrowUpCircle className="size-5 shrink-0 mt-0.5" style={{ color: "var(--primary-700)" }} aria-hidden />
        <div className="flex-1 min-w-0">
          <h2 id="updater-setup-heading" className="font-semibold" style={{ color: "var(--text)" }}>
            Turn on automatic updates
          </h2>
          <p className="mt-1" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
            Your GitHub copy of BoardDrive needs its updater added once. The button opens GitHub
            with the file already filled in: click <strong>Commit changes</strong>, then commit
            again in the box that opens. After that it checks for new releases every Monday, and
            you can run it any time from Actions → Update BoardDrive.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button asChild size="sm">
              <a href={status.setupUrl} target="_blank" rel="noopener noreferrer">
                Add the updater on GitHub
              </a>
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={dismiss}>
              It&apos;s added
            </Button>
          </div>
        </div>
      </section>
    );
  }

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
        {status.setupUrl && (
          <p className="mt-2" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
            GitHub says that page doesn&apos;t exist?{" "}
            <a
              href={status.setupUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--primary-500)" }}
            >
              Add the updater first
            </a>
            , commit it, then come back to this button.
          </p>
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
