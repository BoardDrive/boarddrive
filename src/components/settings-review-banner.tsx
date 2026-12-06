"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, ClipboardCheck, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRole } from "@/lib/role-context";
import { useSettingsModal, type SettingsPanelId } from "@/lib/settings-modal-context";
import {
  SETTINGS_REVIEW_COLLAPSED_COOKIE,
  SETTINGS_REVIEW_EXPAND_EVENT,
  SETTINGS_REVIEW_SNOOZE_COOKIE,
  collapsedCookieMaxAgeDays,
  cookieWithTenant,
  cookieWithoutTenant,
  snoozeCookieValue,
  snoozeExpiry,
  type SettingsReviewSummary,
} from "@/lib/settings-review";

interface ReviewItem {
  id: string;
  title: string;
  value: string;
  where: string;
  panel: SettingsPanelId;
  /** Same anchor strings as src/lib/settings-search.ts. */
  anchor?: string;
}

function readCookie(name: string): string | undefined {
  const match = document.cookie.split("; ").find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : undefined;
}

function writeCookie(name: string, value: string, expires: string) {
  document.cookie =
    `${name}=${encodeURIComponent(value)}; expires=${expires}; path=/; samesite=lax`;
}

/**
 * "Review your district's settings" — shown to superusers of a new district on
 * the dashboard. When to show it is decided on the server
 * (src/lib/settings-review.ts); this only renders it and ends it.
 */
export default function SettingsReviewBanner({
  summary,
  tenantId,
  initiallyCollapsed = false,
}: {
  summary: SettingsReviewSummary;
  tenantId: string;
  /** From the collapse cookie, so a collapsed visit does not flash open. */
  initiallyCollapsed?: boolean;
}) {
  const { tenantSlug, brandLogo } = useRole();
  const { openSettings } = useSettingsModal();
  const [hidden, setHidden] = useState(false);
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  // The dashboard tour opens the tile on its last step, and again whenever the
  // tour ends (including closed early). Deliberately leaves the collapse cookie
  // alone: that records a choice the person made, and this is not one.
  useEffect(() => {
    const expand = () => setCollapsed(false);
    window.addEventListener(SETTINGS_REVIEW_EXPAND_EVENT, expand);
    return () => window.removeEventListener(SETTINGS_REVIEW_EXPAND_EVENT, expand);
  }, []);

  if (hidden) return null;

  // Easy ones first, so a superuser can knock them out quickly.
  const items: ReviewItem[] = [
    {
      id: "meeting-defaults",
      title: "Meeting defaults",
      value: summary.meetingDefaults,
      where: "Settings › Meeting Information",
      panel: "meeting",
      anchor: "settings-district-info",
    },
    {
      id: "users",
      title: "Users and roles",
      value: summary.users,
      where: "Users",
      panel: "users",
    },
    {
      id: "branding",
      title: "Branding",
      value: brandLogo ? "District logo is set" : "No district logo",
      where: "Settings › Branding",
      panel: "meeting",
      anchor: "settings-branding",
    },
    {
      id: "public-visibility",
      title: "Public agenda visibility",
      value: summary.publicVisibility,
      where: "Meeting Tools › Public Agenda Visibility",
      panel: "meeting-tools",
      anchor: "settings-visibility",
    },
    {
      id: "default-template",
      title: "Default meeting template",
      value: summary.defaultTemplate,
      where: "Templates",
      panel: "templates",
    },
    {
      id: "ai-file-enhancements",
      title: "AI file enhancements",
      value: "Better file names and file descriptions",
      where: "AI Tools › Files and Attachments",
      panel: "ai-tools",
      // The Files and Attachments group's anchor, as settings-search.ts uses —
      // the consent cards sit above the description, renaming and summary
      // switches, so this lands on the whole group.
      anchor: "attachmentAiConsentMode",
    },
  ];

  const hideForToday = () => {
    const value = snoozeCookieValue(readCookie(SETTINGS_REVIEW_SNOOZE_COOKIE), tenantId);
    writeCookie(
      SETTINGS_REVIEW_SNOOZE_COOKIE,
      value,
      snoozeExpiry(new Date()).toUTCString()
    );
    setHidden(true);
  };

  const toggleCollapsed = () => {
    const next = !collapsed;
    const current = readCookie(SETTINGS_REVIEW_COLLAPSED_COOKIE);
    const value = next
      ? cookieWithTenant(current, tenantId)
      : cookieWithoutTenant(current, tenantId);
    if (value) {
      const expires = new Date();
      expires.setDate(expires.getDate() + collapsedCookieMaxAgeDays());
      writeCookie(SETTINGS_REVIEW_COLLAPSED_COOKIE, value, expires.toUTCString());
    } else {
      // Drop the cookie rather than leave an empty list behind.
      document.cookie =
        `${SETTINGS_REVIEW_COLLAPSED_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; samesite=lax`;
    }
    setCollapsed(next);
  };

  const markReviewed = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`${prefix}/api/admin/settings-review`, { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setHidden(true);
    } catch {
      setError("Couldn't save. Please try again.");
      setSaving(false);
    }
  };

  return (
    <section
      aria-labelledby="settings-review-heading"
      data-tour="settings-review"
      className="rounded-xl border border-primary-200 bg-primary-50 p-4 md:p-6 flex flex-col gap-4"
    >
      <div className="flex items-start gap-3 md:gap-4">
        <div className="flex size-10 md:size-11 shrink-0 items-center justify-center rounded-xl bg-primary-900 text-white">
          <ClipboardCheck className="size-5" strokeWidth={2} aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          <h2
            id="settings-review-heading"
            className="font-bold text-primary-900 text-[1.0625rem] md:text-[1.1875rem]"
            style={{ fontFamily: "var(--font-display)" }}
          >
            Review your district&apos;s settings
          </h2>
          {!collapsed && (
            <p className="text-sm leading-relaxed text-text-muted max-w-2xl">
              Your district started with default settings. Take a few minutes to check them.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          aria-controls="settings-review-body"
          aria-label={collapsed ? "Expand settings review" : "Collapse settings review"}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-primary-100 hover:text-primary-900 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <ChevronDown
            className={`size-5 transition-transform ${collapsed ? "-rotate-90" : ""}`}
            strokeWidth={2}
            aria-hidden="true"
          />
        </button>
      </div>

      {!collapsed && (
        <div id="settings-review-body" className="flex flex-col gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => openSettings(item.panel, item.anchor)}
                className="group flex items-start gap-2 rounded-lg border border-border bg-card px-4 py-3 text-left transition-colors hover:border-primary-500 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <span className="flex-1 min-w-0 flex flex-col gap-1">
                  <span className="text-[0.9375rem] font-semibold text-primary-900">
                    {item.title}
                  </span>
                  <span className="text-[0.8125rem] text-text-muted">
                    Currently: {item.value}
                  </span>
                  <span className="text-xs text-text-light">{item.where}</span>
                </span>
                <ChevronRight
                  className="mt-0.5 size-4 shrink-0 text-text-light transition-transform group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span className="inline-flex items-center gap-1.5 shrink-0 rounded-full border border-primary-200 bg-card px-2.5 py-1 text-xs font-semibold text-text-muted w-fit">
              <Lock className="size-3.5" aria-hidden="true" />
              Only superusers see this
            </span>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="ghost" onClick={hideForToday} className="h-11">
                Hide for today
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => openSettings("meeting")}
                className="h-11"
              >
                Open all settings
              </Button>
              <Button loading={saving} type="button" onClick={markReviewed} className="h-11">
                {saving ? "Saving…" : "I've reviewed these"}
              </Button>
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
