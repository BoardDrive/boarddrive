"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import {
  BookText,
  Bot,
  Building2,
  Calendar,
  CreditCard,
  Globe,
  HelpCircle,
  Loader2,
  LayoutTemplate,
  MessageSquare,
  NotebookPen,
  Sparkles,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import ConfirmDialog from "@/components/confirm-dialog";
import { ProBadge } from "@/components/pro-badge";
import { useRole } from "@/lib/role-context";
import { BILLING_AVAILABLE } from "@/ee/client";
import { cn } from "@/lib/utils";
import SettingsSearchBox from "@/components/settings-search-box";
import {
  SETTINGS_DIALOG_CLASS,
  SETTINGS_FOOTPRINT,
  SETTINGS_NAV_STYLE,
  settingsNavButtonClass,
} from "@/components/settings-modal-frame";
import { revealSetting } from "@/lib/settings-anchor";
import type { SettingsSearchResult } from "@/lib/settings-search";
import {
  useSettingsModal,
  type SettingsPanelId,
} from "@/lib/settings-modal-context";
import { loadMeetingSettingsPanel } from "@/components/settings-modal-loader";
import { settleBeforeLeaving } from "@/lib/settings-save-guard";

/** Same footprint as the add-item composer. */

// The opening panel goes through the shared loader so the hover/idle preload
// and this lazy component are one chunk request (settings-modal-loader.ts).
const MeetingSettings = dynamic(() => loadMeetingSettingsPanel(), {
  ssr: false,
  loading: PanelLoading,
});
const MeetingTools = dynamic(
  () => import("@/app/(app)/admin/settings/meeting-tools/meeting-tools-client"),
  { ssr: false, loading: PanelLoading }
);
const MinutesTools = dynamic(
  () => import("@/app/(app)/admin/settings/minutes-tools/minutes-tools-client"),
  { ssr: false, loading: PanelLoading }
);
const Templates = dynamic(() => import("@/app/(app)/admin/settings/templates/page"), {
  ssr: false,
  loading: PanelLoading,
});
const UsersPage = dynamic(() => import("@/app/(app)/admin/users/page"), {
  ssr: false,
  loading: PanelLoading,
});
const Billing = dynamic(() => import("@/app/(app)/admin/settings/billing/page"), {
  ssr: false,
  loading: PanelLoading,
});
const Districts = dynamic(() => import("@/app/(app)/platform/tenants/tenants-client"), {
  ssr: false,
  loading: PanelLoading,
});
const HelpInsights = dynamic(
  () => import("@/app/(app)/admin/help-insights/help-insights-client"),
  { ssr: false, loading: PanelLoading }
);
const AITools = dynamic(() => import("@/app/(app)/admin/settings/ai-tools/ai-tools-client"), {
  ssr: false,
  loading: PanelLoading,
});
const Policies = dynamic(() => import("@/app/(app)/admin/settings/policies/page"), {
  ssr: false,
  loading: PanelLoading,
});
const Google = dynamic(() => import("@/app/(app)/admin/settings/google/page"), {
  ssr: false,
  loading: PanelLoading,
});
const AISettings = dynamic(() => import("@/app/(app)/admin/settings/ai/page"), {
  ssr: false,
  loading: PanelLoading,
});
const Prompts = dynamic(() => import("@/app/(app)/admin/prompts/page"), {
  ssr: false,
  loading: PanelLoading,
});

function PanelLoading() {
  // Same reason as ModalOpening: a delayed folder-on-card fallback still
  // flashes when the panel chunk lands just after the reveal delay. Blank is
  // quieter; the panel's own useLoadingGate covers genuine slow fetches.
  return null;
}

interface NavItem {
  id: SettingsPanelId;
  label: string;
  icon: ReactNode;
  tourTarget?: string;
  superuserOnly?: boolean;
  billingOnly?: boolean;
  platformAdminOnly?: boolean;
  /** When false, never show a Pro badge even below Pro. */
  proFeature?: boolean;
}

const MAIN_NAV: NavItem[] = [
  {
    id: "meeting",
    label: "Settings",
    icon: <Calendar className="w-4 h-4" strokeWidth={1.75} />,
  },
  {
    id: "meeting-tools",
    label: "Meeting Tools",
    icon: <Wrench className="w-4 h-4" strokeWidth={1.75} />,
  },
  {
    id: "minutes-tools",
    label: "Minutes Tools",
    icon: <NotebookPen className="w-4 h-4" strokeWidth={1.75} />,
  },
  {
    id: "ai-tools",
    label: "AI Tools",
    icon: <Bot className="w-4 h-4" strokeWidth={1.75} />,
    proFeature: false,
  },
  {
    id: "templates",
    label: "Templates",
    icon: <LayoutTemplate className="w-4 h-4" strokeWidth={1.75} />,
    tourTarget: "nav-templates",
  },
  {
    id: "users",
    label: "Users",
    icon: <Users className="w-4 h-4" strokeWidth={1.75} />,
    tourTarget: "nav-users",
  },
  {
    id: "billing",
    label: "Plan & Billing",
    icon: <CreditCard className="w-4 h-4" strokeWidth={1.75} />,
    superuserOnly: true,
    billingOnly: true,
  },
  {
    id: "districts",
    label: "Districts",
    icon: <Building2 className="w-4 h-4" strokeWidth={1.75} />,
    platformAdminOnly: true,
  },
];

const PRO_NAV: NavItem[] = [
  {
    id: "help-insights",
    label: "Help Insights",
    icon: <HelpCircle className="w-4 h-4" strokeWidth={1.75} />,
    proFeature: false,
  },
  {
    id: "policies",
    label: "Library",
    icon: <BookText className="w-4 h-4" strokeWidth={1.75} />,
  },
  {
    id: "google",
    label: "Google",
    icon: <Globe className="w-4 h-4" strokeWidth={1.75} />,
  },
  {
    id: "ai",
    label: "AI Settings",
    icon: <Sparkles className="w-4 h-4" strokeWidth={1.75} />,
    platformAdminOnly: true,
  },
  {
    id: "prompts",
    label: "AI Prompts",
    icon: <MessageSquare className="w-4 h-4" strokeWidth={1.75} />,
  },
];

/** Panels that render their own <GuidedTour> — the only ones where a manual
 *  "?" trigger has anything to start. The Settings → Templates → Users tour
 *  was removed (its multi-panel relay flashed on every handoff); AI Prompts
 *  is a standalone, single-panel tour, unaffected. */
const TOUR_PANELS = new Set<SettingsPanelId>(["prompts"]);

const PANEL_TITLE: Record<SettingsPanelId, string> = {
  meeting: "Settings",
  "meeting-tools": "Meeting Tools",
  "minutes-tools": "Minutes Tools",
  templates: "Templates",
  users: "Users",
  billing: "Plan & Billing",
  districts: "Districts",
  "help-insights": "Help Insights",
  "ai-tools": "AI Tools",
  policies: "Library",
  google: "Google",
  ai: "AI Settings",
  prompts: "AI Prompts",
};

function PanelBody({ panel }: { panel: SettingsPanelId }) {
  switch (panel) {
    case "meeting":
      return <MeetingSettings initialSettings={null} />;
    case "meeting-tools":
      return <MeetingTools initialSettings={null} />;
    case "minutes-tools":
      return <MinutesTools initialSettings={null} />;
    case "templates":
      return <Templates />;
    case "users":
      return <UsersPage />;
    case "billing":
      return <Billing />;
    case "districts":
      return <Districts />;
    case "help-insights":
      return <HelpInsights />;
    case "ai-tools":
      return <AITools initialSettings={null} />;
    case "policies":
      return <Policies />;
    case "google":
      return <Google />;
    case "ai":
      return <AISettings />;
    case "prompts":
      return <Prompts />;
    default: {
      const _exhaustive: never = panel;
      return _exhaustive;
    }
  }
}

function NavButton({
  item,
  active,
  showProBadge,
  onSelect,
}: {
  item: NavItem;
  active: boolean;
  showProBadge: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      {...(item.tourTarget ? { "data-tour": item.tourTarget } : {})}
      className={settingsNavButtonClass(active)}
      style={{ fontSize: "0.875rem" }}
    >
      <span className={active ? "text-white" : "text-white/45"}>{item.icon}</span>
      <span className="flex-1 font-medium">{item.label}</span>
      {showProBadge && <ProBadge />}
    </button>
  );
}

/**
 * District settings as a composer-sized modal: dark left nav (same options as
 * the old tier-2 sidebar) and a scrollable panel. The top-right X blurs the
 * active field (flushing autosave) and closes.
 */
export default function SettingsModal() {
  const { open, panel, setPanel, closeSettings, pendingAnchor, setPendingAnchor } =
    useSettingsModal();
  const { role, isProEnabled, isMultiTenant } = useRole();
  const isPlatformAdmin = role === "PLATFORM_ADMIN";
  const bodyRef = useRef<HTMLDivElement>(null);
  // Anchor a search result (or an openSettings caller) asked for lives in the
  // context, so a deep link from outside the modal scrolls the same way.

  const mainItems = useMemo(
    () =>
      MAIN_NAV.filter((item) => {
        if (item.platformAdminOnly && !isPlatformAdmin) return false;
        if (item.billingOnly && !BILLING_AVAILABLE) return false;
        if (item.superuserOnly && role !== "SUPERUSER" && !isPlatformAdmin) return false;
        return true;
      }),
    [isPlatformAdmin, role]
  );

  const proItems = useMemo(() => {
    const platformOnly = new Set<SettingsPanelId>(["google", "ai"]);
    return PRO_NAV.filter((item) => {
      if (item.platformAdminOnly && !isPlatformAdmin) return false;
      if (!isMultiTenant || isPlatformAdmin) return true;
      return !platformOnly.has(item.id);
    });
  }, [isMultiTenant, isPlatformAdmin]);

  const visiblePanels = useMemo(
    () => new Set<SettingsPanelId>([...mainItems, ...proItems].map((item) => item.id)),
    [mainItems, proItems]
  );

  // Panels are lazy and fetch before rendering, so this waits for the field
  // rather than scrolling to wherever the page happens to be right now.
  useEffect(() => {
    if (!open || !pendingAnchor) return;
    const root = bodyRef.current;
    if (!root) return;
    return revealSetting(root, pendingAnchor.anchor);
  }, [open, panel, pendingAnchor]);

  // Closing, and moving to another panel, both unmount the panel — and with it
  // any edit that did not save. Panels report their autosave state to a small
  // registry (settings-save-guard.ts); every way out goes through `leaveAfterSaves`,
  // which waits for a save that is still running and, if one failed, asks before
  // throwing the edit away. `guarding` is the wait; `unsaved` is the question.
  const [guarding, setGuarding] = useState(false);
  const [unsaved, setUnsaved] = useState<{ messages: string[]; failed: boolean; proceed: () => void } | null>(null);
  const guardingRef = useRef(false);

  const leaveAfterSaves = async (proceed: () => void) => {
    if (guardingRef.current) return;
    // Blur flushes the field being edited (that is what triggers its autosave).
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    const failed = await settleBeforeLeaving({
      onWaiting: () => {
        guardingRef.current = true;
        setGuarding(true);
      },
    });
    guardingRef.current = false;
    setGuarding(false);
    // A failed save and an edit nobody pressed Save on both lose work on close.
    if (failed.count > 0 || failed.unsaved > 0) {
      setUnsaved({ messages: failed.messages, failed: failed.count > 0, proceed });
    } else proceed();
  };

  const requestClose = () => void leaveAfterSaves(closeSettings);

  const goToPanel = (next: SettingsPanelId, anchor: string | null) => {
    // Jumping within the panel already open unmounts nothing.
    if (next === panel) {
      setPendingAnchor(anchor);
      return;
    }
    void leaveAfterSaves(() => {
      setPanel(next);
      setPendingAnchor(anchor);
    });
  };

  const onSearchSelect = (result: SettingsSearchResult) => goToPanel(result.panel, result.anchor ?? null);

  const selectPanel = (next: SettingsPanelId) => goToPanel(next, null);

  return (
    <>
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) requestClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        // Keep focus in the panel so the first field isn't stolen on open.
        onOpenAutoFocus={(e) => e.preventDefault()}
        className={cn(SETTINGS_FOOTPRINT, SETTINGS_DIALOG_CLASS)}
      >
        <DialogTitle className="sr-only">{PANEL_TITLE[panel]}</DialogTitle>
        <div className="flex min-h-0 flex-1">
          <aside
            className="hidden w-[200px] shrink-0 flex-col overflow-y-auto border-r md:flex"
            style={SETTINGS_NAV_STYLE}
          >
            <div className="px-3 pt-4">
              <SettingsSearchBox
                visiblePanels={visiblePanels}
                onSelect={onSearchSelect}
                variant="dark"
              />
            </div>
            <div className="space-y-0.5 px-3 pb-4 pt-3">
              {mainItems.map((item) => (
                <NavButton
                  key={item.id}
                  item={item}
                  active={panel === item.id}
                  showProBadge={false}
                  onSelect={() => selectPanel(item.id)}
                />
              ))}
              {proItems.map((item) => {
                const isProFeature = item.proFeature !== false;
                return (
                  <NavButton
                    key={item.id}
                    item={item}
                    active={panel === item.id}
                    showProBadge={!isProEnabled && isProFeature}
                    onSelect={() => selectPanel(item.id)}
                  />
                );
              })}
            </div>
          </aside>

          <div className="flex min-w-0 flex-1 flex-col" style={{ background: "var(--background, #fff)" }}>
            {/* The panel's own toolbar, in normal flow ABOVE the scroll
                container rather than floating over it. As an overlay these
                two controls sat on top of whatever the panel had scrolled
                under them — and on top of the scrollbar, which the pointer
                then could not reach in that corner. Their card fill and
                shadow existed only to stay legible against that moving
                content; in a bar of their own they need neither.

                It carries no rule and the panel's own white: the bar is not
                a section of its own, only the strip the panel does not
                scroll through, and a border across the top of every panel
                read as chrome the settings did not have.

                Its height is load-bearing. 48px here plus the panels' own
                `md:pt-3` puts a panel's <h1> on the same line as the rail's
                first nav item, which is the entry that opened it — so the
                title reads as that row's heading rather than as a second,
                lower start to the page. Change the padding on either side of
                that and they come apart. */}
            <div
              className="flex shrink-0 items-center justify-end gap-1.5 px-3 py-2"
              style={{ background: "var(--card)" }}
            >
              {TOUR_PANELS.has(panel) && (
                <button
                  type="button"
                  title="Tour this page"
                  aria-label="Tour this page"
                  onClick={() => window.dispatchEvent(new CustomEvent("start-tour"))}
                  className="flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-black/[0.06]"
                  style={{ color: "var(--text-muted)" }}
                >
                  <HelpCircle className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                title="Save and close"
                aria-label="Save and close"
                onClick={requestClose}
                disabled={guarding}
                aria-busy={guarding || undefined}
                className="flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-black/[0.06]"
                style={{ color: "var(--text-muted)" }}
              >
                {guarding ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                )}
              </button>
            </div>
            {/* Mobile search + panel picker — desktop uses the left rail. */}
            <div
              className="border-b px-3 pb-2 pt-2 md:hidden"
              style={{ borderColor: "var(--border)", background: "var(--surface)" }}
            >
              <SettingsSearchBox
                visiblePanels={visiblePanels}
                onSelect={onSearchSelect}
                variant="light"
              />
            </div>
            <div
              className="flex gap-1 overflow-x-auto border-b px-3 py-2 md:hidden"
              style={{ borderColor: "var(--border)", background: "var(--surface)" }}
            >
              {[...mainItems, ...proItems].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectPanel(item.id)}
                  className={cn(
                    "shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                    panel === item.id
                      ? "bg-primary text-primary-foreground"
                      : "bg-transparent hover:bg-black/[0.04]"
                  )}
                  style={
                    panel === item.id
                      ? undefined
                      : { color: "var(--text-muted)", border: "1px solid var(--border)" }
                  }
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto">
              {/* Remount on panel change so each page's local state starts clean.
                  The key is not the cost it once was: each panel used to refetch
                  GET /api/settings on every remount and show "Loading settings…"
                  while it did, because the modal (unlike the full pages) has no
                  server render to seed `initialSettings` from. The three seeded
                  panels now read a shared snapshot — warm, synchronously, during
                  render — so tabbing between them is free. See
                  src/lib/settings-snapshot.ts. */}
              <PanelBody key={panel} panel={panel} />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
    <ConfirmDialog
      open={unsaved !== null}
      onCancel={() => setUnsaved(null)}
      title={unsaved?.failed === false ? "You have unsaved changes" : "Some changes didn't save"}
      description={
        unsaved?.failed === false ? (
          <>
            You&apos;ve edited this page but haven&apos;t saved. Press its Save button first, or leave and
            discard your edits.
          </>
        ) : (
          <>
            A change on this page couldn&apos;t be saved, so leaving it now will discard it.
            {unsaved && unsaved.messages.length > 0 && (
              <>
                {" "}
                The reason given: <strong>{unsaved.messages.join(" · ")}</strong>
              </>
            )}
          </>
        )
      }
      confirmLabel="Discard and leave"
      cancelLabel="Keep editing"
      confirmTone="destructive"
      tone="destructive"
      onConfirm={() => {
        const proceed = unsaved?.proceed;
        setUnsaved(null);
        proceed?.();
      }}
    />
    </>
  );
}
