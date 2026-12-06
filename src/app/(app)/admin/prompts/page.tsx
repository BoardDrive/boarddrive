"use client";

import { useState, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRole } from "@/lib/role-context";
import { useSaveGuard, useUnsavedGuard } from "@/lib/use-save-guard";
import { createApi } from "@/lib/api-client";
import type { PromptWithValue } from "@/lib/types";
import { ProBadge } from "@/components/pro-badge";
import type { TourStep } from "@/components/guided-tour";
import { useFeature } from "@/lib/use-feature";
import { FadeIn } from "@/components/fade-in";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import { Loader2 } from "lucide-react";

// Dormant until a "start-tour" event, so it has no business in the chunk that
// paints the page. framer-motion is why it is heavy.
const GuidedTour = dynamic(() => import("@/components/guided-tour"), { ssr: false });

const PROMPTS_TOUR_STEPS: TourStep[] = [
  {
    target: "prompts-editor",
    title: "Prompt Editor",
    description:
      "Each card holds the instructions behind one AI feature: file labels, summaries, reviews and the podcast. Make small, specific additions and click Save; changes apply within 5 minutes. Reset to Default undoes a custom version.",
    placement: "bottom",
  },
];

/** Page frame shared by the real page and its permission/plan fallbacks, so the
 *  heading doesn't jump around between states. */
function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
      <FadeIn y={-8} className="mb-8">
        <h1
          className="font-semibold tracking-tight mt-1 heading-accent"
          style={{
            fontFamily: "var(--font-display)",
            color: "var(--primary-900)",
            fontSize: "clamp(1.75rem, 5vw, 2.25rem)",
          }}
        >
          <span className="inline-flex items-center gap-2.5">
            AI Prompts
            <ProBadge />
          </span>
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
          Customize the prompts used for AI features. Edits take effect within 5 minutes.
        </p>
      </FadeIn>
      {children}
    </div>
  );
}

export default function PromptsPage() {
  const { role, tenantSlug, isProEnabled } = useRole();
  // Memoized so effects can depend on it honestly: an unmemoized
  // createApi() returns a new object every render, which is why the load
  // effect below had to omit it and claim to run only on mount.
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const promptLibrary = useFeature(prefix, "promptEditingEnabled");
  const [items, setItems] = useState<PromptWithValue[]>([]);
  const [localValues, setLocalValues] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<Record<string, string>>({});
  // Tell the settings modal whether a save is running / failed, and whether any
  // prompt has edits its Save button has not been pressed for.
  const guard = useSaveGuard();
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One paint for the whole panel: the folder mark holds the space until
  // there is something to show, and holds itself long enough not to blink.
  // See settings-panel-loading.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(loaded);

  useEffect(() => {
    api.prompts.list().then((data) => {
      setItems(data);
      setLocalValues(Object.fromEntries(data.map((p) => [p.key, p.currentValue])));
      setLoaded(true);
    }).catch((err) => {
      setError(err?.message ?? "Failed to load prompts");
      setLoaded(true);
    });
  }, [api]);

  useUnsavedGuard(items.some((p) => localValues[p.key] !== undefined && localValues[p.key] !== p.currentValue));

  if (!promptLibrary.enabled) {
    return (
      <PageShell>
        {promptLibrary.locked ? (
          <div
            className="rounded-xl p-6"
            style={{ background: "var(--surface-warm)", border: "1px solid var(--border-light)" }}
          >
            <p style={{ color: "var(--text)", fontSize: "1rem", marginBottom: "0.75rem" }}>
              AI Prompt Library is part of the paid plan.
            </p>
            <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              Contact your BoardDrive administrator to enable it for your district.
            </p>
          </div>
        ) : (
          <>
            <p style={{ color: "var(--text-muted)", fontSize: "1.125rem" }}>
              AI is turned off for this district.
            </p>
            <Link href={`${prefix}/dashboard`} className="mt-2 inline-block" style={{ color: "var(--primary-500)", fontSize: "1rem" }}>
              ← Back to Dashboard
            </Link>
          </>
        )}
      </PageShell>
    );
  }

  if (role !== "SUPERUSER" && role !== "PLATFORM_ADMIN") {
    return (
      <PageShell>
        <p style={{ color: "var(--text-muted)", fontSize: "1.125rem" }}>
          Access denied. Only administrators can manage prompts.
        </p>
        <Link href={`${prefix}/dashboard`} className="mt-2 inline-block" style={{ color: "var(--primary-500)", fontSize: "1rem" }}>
          ← Back to Dashboard
        </Link>
      </PageShell>
    );
  }

  async function handleSave(key: string) {
    setSavingKey(key);
    setSaveError((prev) => ({ ...prev, [key]: "" }));
    guard.saving();
    try {
      const updated = await api.prompts.update(key, localValues[key]);
      setItems(updated);
      setLocalValues(Object.fromEntries(updated.map((p) => [p.key, p.currentValue])));
      guard.saved();
    } catch (err) {
      const message = (err as Error)?.message ?? "Save failed";
      setSaveError((prev) => ({ ...prev, [key]: message }));
      guard.failed(message);
    } finally {
      setSavingKey(null);
    }
  }

  async function handleReset(key: string) {
    if (!confirm("Reset this prompt to the default? Your custom version will be permanently deleted.")) return;
    try {
      await api.prompts.reset(key);
      const updated = await api.prompts.list();
      setItems(updated);
      setLocalValues(Object.fromEntries(updated.map((p) => [p.key, p.currentValue])));
    } catch (err) {
      console.error("Failed to reset prompt:", err);
    }
  }

  return (
    <PageShell>
      {loadPending ? (
        <SettingsPanelLoading visible={loaderVisible} label="Loading prompts" />
      ) : error ? (
        <div className="py-8 px-4 rounded-xl" style={{ background: "var(--error-bg, #fef2f2)", color: "var(--error, #dc2626)", border: "1px solid var(--error-border, #fecaca)" }}>
          <strong>Error loading prompts:</strong> {error}
        </div>
      ) : (
        <div className="space-y-10">
          {[
            {
              title: "Item Edits",
              keys: ["writing_review", "file_description"],
            },
            {
              title: "Summaries",
              keys: ["school_board_policy_analyst", "item_summary"],
            },
            {
              title: "Reviews",
              keys: ["meeting_quality_feedback", "minutes_quality_review", "minutes_writing_review"],
            },
            {
              title: "Audio",
              keys: ["podcast_script"],
            },
          ].map((section, sectionIdx) => {
            const sectionItems = section.keys
              .map((k) => items.find((p) => p.key === k))
              .filter(Boolean) as PromptWithValue[];
            return (
              <div key={section.title}>
                <h2
                  className="font-semibold mb-4"
                  style={{ fontSize: "1.125rem", color: "var(--text)" }}
                >
                  {section.title}
                </h2>
                <div className="space-y-6">
                  {sectionItems.map((prompt, idx) => {
            const isDirty = localValues[prompt.key] !== prompt.currentValue;
            const hasToggle = prompt.enabled !== undefined;
            const isEnabled = hasToggle ? prompt.enabled === true : true;
            return (
              <FadeIn
        key={prompt.key}
                {...(sectionIdx === 0 && idx === 0 ? { "data-tour": "prompts-editor" } : {})}
                className="rounded-xl p-6"
                style={{
                  background: "var(--card)",
                  border: "1px solid var(--border-light)",
                  boxShadow: "var(--shadow-sm)",
                  opacity: hasToggle && !isEnabled ? 0.65 : 1,
                }}>
                <div className="flex items-start justify-between gap-3 mb-2">
                  <h2
                    className="font-semibold tracking-widest uppercase flex items-center gap-2"
                    style={{ fontSize: "0.8125rem", color: "var(--text-light)", letterSpacing: "0.08em" }}
                  >
                    {prompt.label}
                  </h2>
                  <span
                    className="shrink-0 px-2 py-0.5 rounded-full text-xs font-medium"
                    style={
                      prompt.isOverridden
                        ? { background: "var(--warning-bg, #fffbeb)", color: "var(--warning, #d97706)" }
                        : { background: "var(--surface-warm)", color: "var(--text-light)" }
                    }
                  >
                    {prompt.isOverridden ? "Custom" : "Default"}
                  </span>
                </div>
                {hasToggle && (
                  <p className="mb-3 text-xs" style={{ color: "var(--text-muted)" }}>
                    {isEnabled ? "Tool is on." : "Tool is off — this prompt will not run."}{" "}
                    <Link
                      href={`${prefix}/admin/settings/ai-tools`}
                      style={{ color: "var(--primary-500)" }}
                    >
                      Change in AI Tools
                    </Link>
                  </p>
                )}
                <p className="mb-4" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
                  {prompt.description}
                </p>
                <textarea
                  value={localValues[prompt.key] ?? ""}
                  onChange={(e) =>
                    isProEnabled && setLocalValues((prev) => ({ ...prev, [prompt.key]: e.target.value }))
                  }
                  readOnly={!isProEnabled}
                  rows={10}
                  className="w-full rounded-lg px-4 py-3 resize-y outline-none"
                  style={{
                    fontFamily: "monospace",
                    fontSize: "0.8125rem",
                    lineHeight: "1.6",
                    border: "1px solid var(--border)",
                    background: isProEnabled ? "var(--surface)" : "var(--surface-warm, var(--surface))",
                    color: isProEnabled ? "var(--text)" : "var(--text-muted)",
                    cursor: isProEnabled ? undefined : "default",
                  }}
                />
                {isProEnabled && (
                  <div className="flex items-center justify-between mt-3 gap-3">
                    <div>
                      {prompt.isOverridden && (
                        <button
                          onClick={() => handleReset(prompt.key)}
                          className="px-4 py-2 rounded-lg font-medium transition-colors"
                          style={{
                            background: "var(--surface)",
                            color: "var(--text-muted)",
                            border: "1px solid var(--border)",
                            fontSize: "0.875rem",
                          }}
                        >
                          Reset to Default
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      {saveError[prompt.key] && (
                        <span style={{ color: "var(--error, #dc2626)", fontSize: "0.8125rem" }}>
                          {saveError[prompt.key]}
                        </span>
                      )}
                      <button
                        onClick={() => handleSave(prompt.key)}
                        disabled={savingKey === prompt.key || !isDirty}
                        className="px-5 py-2 rounded-lg font-medium transition-colors"
                        style={{
                          background: "var(--primary-900)",
                          color: "white",
                          fontSize: "0.9375rem",
                          opacity: savingKey === prompt.key || !isDirty ? 0.5 : 1,
                          cursor: savingKey === prompt.key || !isDirty ? "not-allowed" : "pointer",
                        }}
                      >
                        {savingKey === prompt.key && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                        {savingKey === prompt.key ? "Saving..." : "Save"}
                      </button>
                    </div>
                  </div>
                )}
              </FadeIn>
            );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <GuidedTour tourId="prompts" steps={PROMPTS_TOUR_STEPS} eventName="start-tour" />
    </PageShell>
  );
}
