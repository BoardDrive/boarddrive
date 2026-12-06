"use client";

/**
 * Customize Minutes — the minutes editor's own settings dialog, opened from
 * the side rail.
 *
 * The district Settings modal's frame (same size, dark nav, close bar), but
 * the nav lists the Minutes Tools settings one by one and the panel shows just
 * the one picked. Each entry is Minutes Tools itself, focused on that setting
 * (`MinutesToolsClient`'s `focus`), so the two can never save differently.
 * These are district settings, not this meeting's.
 */

import { useEffect, useMemo, useState, type ComponentType } from "react";
import dynamic from "next/dynamic";
import {
  ArrowUpRight,
  Download,
  FileCheck,
  Gavel,
  ImageIcon,
  LayoutList,
  PenLine,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  SETTINGS_DIALOG_CLASS,
  SETTINGS_FOOTPRINT,
  SETTINGS_NAV_STYLE,
  settingsNavButtonClass,
} from "@/components/settings-modal-frame";
import { useSettingsModal } from "@/lib/settings-modal-context";
import { cn } from "@/lib/utils";
import {
  MINUTES_SETTINGS_SECTIONS,
  type MinutesSettingsSectionId,
} from "@/app/(app)/admin/settings/minutes-tools/minutes-settings-sections";

const MinutesTools = dynamic(
  () => import("@/app/(app)/admin/settings/minutes-tools/minutes-tools-client"),
  { ssr: false, loading: () => null },
);

const ICONS: Record<MinutesSettingsSectionId, ComponentType<{ className?: string; strokeWidth?: number }>> = {
  "starting-text": PenLine,
  "export-location": Download,
  "export-format": LayoutList,
  "motion-wording": Gavel,
  header: ImageIcon,
  "ai-maker": Sparkles,
  "ai-review": FileCheck,
  speakers: Users,
};

export default function CustomizeMinutesModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { open: districtSettingsOpen, openSettings } = useSettingsModal();
  const [active, setActive] = useState<MinutesSettingsSectionId>(MINUTES_SETTINGS_SECTIONS[0].id);
  const [query, setQuery] = useState("");

  // The district Settings modal can be opened from inside a panel (the AI
  // Minutes card links to AI Tools). Two modal dialogs fight over focus, so
  // this one steps aside.
  useEffect(() => {
    if (districtSettingsOpen && open) onOpenChange(false);
  }, [districtSettingsOpen, open, onOpenChange]);

  const close = () => {
    // Flush a half-typed field (the speaker labels save on blur), as the
    // district modal's close does.
    const el = document.activeElement;
    if (el instanceof HTMLElement) el.blur();
    onOpenChange(false);
  };

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = MINUTES_SETTINGS_SECTIONS.filter(
      (s) =>
        !q ||
        [s.label, s.title, s.description, s.group].some((text) => text.toLowerCase().includes(q)),
    );
    const byGroup = new Map<string, typeof matches>();
    for (const s of matches) byGroup.set(s.group, [...(byGroup.get(s.group) ?? []), s]);
    return [...byGroup.entries()];
  }, [query]);

  const section = MINUTES_SETTINGS_SECTIONS.find((s) => s.id === active) ?? MINUTES_SETTINGS_SECTIONS[0];

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent
        showCloseButton={false}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className={cn(SETTINGS_FOOTPRINT, SETTINGS_DIALOG_CLASS)}
      >
        <DialogTitle className="sr-only">Customize Minutes: {section.title}</DialogTitle>
        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-[200px] shrink-0 flex-col overflow-y-auto border-r md:flex" style={SETTINGS_NAV_STYLE}>
            <div className="px-3 pt-4">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Search minutes settings"
                  placeholder="Search…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && groups[0]) {
                      setActive(groups[0][1][0].id);
                      setQuery("");
                    } else if (e.key === "Escape" && query) {
                      // Clear the search rather than closing the dialog.
                      e.preventDefault();
                      e.stopPropagation();
                      setQuery("");
                    }
                  }}
                  className="w-full rounded-lg bg-white/8 py-2 pl-8 pr-3 text-white outline-none transition-colors placeholder:text-white/40 focus:bg-white/12"
                  style={{ fontSize: "0.875rem" }}
                />
              </div>
            </div>
            <nav aria-label="Minutes settings" className="px-3 pb-4 pt-1">
              {groups.map(([group, items]) => (
                <div key={group}>
                  <div
                    className="px-3 pb-1 pt-3 font-semibold uppercase tracking-wider text-white/40"
                    style={{ fontSize: "0.6875rem" }}
                  >
                    {group}
                  </div>
                  <div className="space-y-0.5">
                    {items.map((item) => {
                      const Icon = ICONS[item.id];
                      const on = item.id === active;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-current={on ? "page" : undefined}
                          onClick={() => setActive(item.id)}
                          className={settingsNavButtonClass(on)}
                          style={{ fontSize: "0.9375rem" }}
                        >
                          <span className={on ? "text-white" : "text-white/45"}>
                            <Icon className="h-4 w-4" strokeWidth={1.75} />
                          </span>
                          <span className="flex-1 font-medium">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {groups.length === 0 && (
                <p className="px-3 pt-3 text-white/45" style={{ fontSize: "0.8125rem" }}>
                  No minutes setting matches.
                </p>
              )}
              <div className="mt-4 border-t pt-3" style={{ borderColor: "rgba(255,255,255,0.08)" }}>
                <button
                  type="button"
                  onClick={() => openSettings("minutes-tools")}
                  className={settingsNavButtonClass(false)}
                  style={{ fontSize: "0.8125rem" }}
                >
                  <ArrowUpRight className="h-4 w-4 text-white/45" strokeWidth={1.75} />
                  <span className="flex-1">All district settings</span>
                </button>
              </div>
            </nav>
          </aside>

          <div className="flex min-w-0 flex-1 flex-col" style={{ background: "var(--background, #fff)" }}>
            {/* Same 48px bar as the district modal, which with the panel's
                `md:pt-3` puts its <h1> level with the first nav entry. */}
            <div className="flex shrink-0 items-center justify-end gap-1.5 px-3 py-2" style={{ background: "var(--card)" }}>
              <button
                type="button"
                title="Save and close"
                aria-label="Save and close"
                onClick={close}
                className="flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-black/[0.06]"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            {/* Mobile picker — desktop uses the left nav. */}
            <div
              className="flex gap-1 overflow-x-auto border-b px-3 py-2 md:hidden"
              style={{ borderColor: "var(--border)", background: "var(--surface)" }}
            >
              {MINUTES_SETTINGS_SECTIONS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActive(item.id)}
                  className={cn(
                    "shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                    item.id === active ? "bg-primary text-primary-foreground" : "bg-transparent hover:bg-black/[0.04]",
                  )}
                  style={item.id === active ? undefined : { color: "var(--text-muted)", border: "1px solid var(--border)" }}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {/* Remount per setting so each starts from the shared snapshot. */}
              <MinutesTools key={section.id} initialSettings={null} focus={section} />
              <p className="mx-auto max-w-5xl px-4 pb-8 md:px-6" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                Applies to every meeting in the district. Also in Settings → Minutes Tools.
              </p>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
