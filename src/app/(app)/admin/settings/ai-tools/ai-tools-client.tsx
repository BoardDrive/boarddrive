"use client";

import { Fragment, useState, useEffect, useRef, useMemo, useCallback } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { Bot, CircleHelp, FileText, Mail, MessageCircleQuestion, Ban, Wand2 } from "lucide-react";
import { useRole } from "@/lib/role-context";
import { useBetaGranted } from "@/lib/use-feature";
import { signalRoutePageReady } from "@/lib/route-skeleton";
import { createApi } from "@/lib/api-client";
import { HelpTooltip } from "@/components/help-tooltip";
import ConfirmDialog from "@/components/confirm-dialog";
import { ProBadge } from "@/components/pro-badge";
import { TileSaveButton, renderToolRow, type ToolRow } from "../settings-shared";
import { peekSettingsSnapshot, readSettingsSnapshot, invalidateSettingsSnapshot } from "@/lib/settings-snapshot";
import { useSaveGuard } from "@/lib/use-save-guard";
import { FadeIn } from "@/components/fade-in";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import PhoneBriefingAudience from "./phone-briefing-audience";
import { DOCUMENT_CHAT_ROLES } from "@/lib/permissions";
import AiMinutesCard from "../ai-minutes-card";
import MinutesReviewRow from "../minutes-review-row";

/**
 * One settings snapshot → every value this page renders, defaults included.
 * Shared by the server-rendered seed and the fallback fetch so the two cannot
 * disagree; `null` yields the defaults the useState calls used to hardcode.
 */
function deriveAiToolsSettings(data: Record<string, string> | null) {
  const d = data ?? {};
  return {
    // Unset means enabled, matching isAiEnabled() on the server.
    aiEnabled: d.aiEnabled !== "false",
    // Every plan chooses; unset means always, matching getAttachmentConsentMode().
    attachmentAiConsentMode: (d.attachmentAiConsentMode === "ask" || d.attachmentAiConsentMode === "never"
      ? d.attachmentAiConsentMode
      : "always") as "ask" | "always" | "never",
    // Unset = on, matching the registry default in features.ts (every plan).
    aiFileDescriptionEnabled: d.aiFileDescriptionEnabled !== "false",
    // Same default. A district that had descriptions off before the two were
    // split has "false" stored here too (tenant migration 0044).
    aiFileRenameEnabled: d.aiFileRenameEnabled !== "false",
    aiAttachmentSummaryEnabled: d.aiAttachmentSummaryEnabled === "true",
    aiMeetingFeedbackEnabled: d.aiMeetingFeedbackEnabled === "true",
    aiPodcastEnabled: d.aiPodcastEnabled === "true",
    aiPhoneBriefingEnabled: d.aiPhoneBriefingEnabled === "true",
    aiItemSummaryEnabled: d.aiItemSummaryEnabled === "true",
    aiTargetedReviewEnabled: d.aiTargetedReviewEnabled === "true",
    showSummary: d.showSummary !== "false",
    // Unset = on, matching the registry default in features.ts. Reading it
    // as `=== "true"` showed the toggle off for a district with no stored
    // row while the assistant was in fact running.
    helpAssistantEnabled: d.helpAssistantEnabled !== "false",
    commandBarEnabled: d.commandBarEnabled === "true",
    commandBarEmails: d.commandBarEmails ?? "",
    aiPhoneBriefingEmails: d.aiPhoneBriefingEmails ?? "",
    aiDocumentChatEnabled: d.aiDocumentChatEnabled === "true",
    aiDocumentChatEmails: d.aiDocumentChatEmails ?? "",
    agendaEmailEnabled: d.agendaEmailEnabled === "true",
    agendaEmailInboxSection: d.agendaEmailInboxSection ?? "",
  };
}

const EMAIL_DESC =
  "Give the district an email address that turns a one-line note (\"add student achievement data to Discussion\") into a draft item on the next unpublished meeting. Only people who already have an account here can use it, and everything it creates is a draft.";

export default function AIToolsClient({
  initialSettings,
  aiAvailable: initialAiAvailable = null,
}: {
  /** Server-rendered snapshot, or null when this render could not produce one. */
  initialSettings: Record<string, string> | null;
  /**
   * Whether the deployment has any AI credential (src/lib/ai-credentials.ts).
   * Null = not known yet; the settings modal has no server render, so it asks.
   */
  aiAvailable?: boolean | null;
}) {
  const pathname = usePathname();
  const { role, plan, tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);
  // Betas the platform has not granted this district get no switch here.
  const betaGranted = useBetaGranted(prefix);

  // A warm shared snapshot counts as a server seed: it is the same payload from
  // the same endpoint. Reading it HERE, during render, rather than in the effect
  // below is what removes the settings modal's "Loading settings…" flash — the
  // modal has no server render to pass `initialSettings`, so every panel it
  // opened took the fetch path.
  const seedSettings = initialSettings ?? peekSettingsSnapshot(tenantSlug);

  // Read once, at mount: useState only ever consults its initial value on the
  // first render, and after that the setters own these.
  const [seed] = useState(() => deriveAiToolsSettings(seedSettings));
  // Master switch. Unset means ON — see src/lib/ai-settings.ts. Every other
  // AI toggle on this page is subordinate to it.
  const [aiEnabled, setAiEnabled] = useState(seed.aiEnabled);
  const [confirmAiOff, setConfirmAiOff] = useState(false);
  // Without a credential the district's switch decides nothing: AI is off on
  // the server whatever it says. Show that instead of a switch reading "On".
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(initialAiAvailable);
  useEffect(() => {
    if (initialAiAvailable !== null) return;
    let cancelled = false;
    fetch(`${prefix}/api/admin/ai-status`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { available?: boolean } | null) => {
        if (!cancelled && typeof body?.available === "boolean") setAiAvailable(body.available);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initialAiAvailable, prefix]);
  const aiNotSetUp = aiAvailable === false;
  const showTools = aiEnabled && !aiNotSetUp;
  const [attachmentAiConsentMode, setAttachmentAiConsentMode] =
    useState<"ask" | "always" | "never">(seed.attachmentAiConsentMode);

  // Feature-enable flags (not just menu visibility) — also checked server-side
  // wherever these AI features are actually invoked. Default off: an AI
  // feature must be explicitly turned on, not just have its menu item shown.
  const [aiFileDescriptionEnabled, setAiFileDescriptionEnabled] = useState(seed.aiFileDescriptionEnabled);
  const [aiFileRenameEnabled, setAiFileRenameEnabled] = useState(seed.aiFileRenameEnabled);
  const [aiAttachmentSummaryEnabled, setAiAttachmentSummaryEnabled] = useState(seed.aiAttachmentSummaryEnabled);
  const [aiMeetingFeedbackEnabled, setAiMeetingFeedbackEnabled] = useState(seed.aiMeetingFeedbackEnabled);
  const [aiPodcastEnabled, setAiPodcastEnabled] = useState(seed.aiPodcastEnabled);
  const [aiPhoneBriefingEnabled, setAiPhoneBriefingEnabled] = useState(seed.aiPhoneBriefingEnabled);
  const [aiItemSummaryEnabled, setAiItemSummaryEnabled] = useState(seed.aiItemSummaryEnabled);
  const [aiTargetedReviewEnabled, setAiTargetedReviewEnabled] = useState(seed.aiTargetedReviewEnabled);
  const [showSummary, setShowSummary] = useState(seed.showSummary);
  const [helpAssistantEnabled, setHelpAssistantEnabled] = useState(seed.helpAssistantEnabled);
  // Beta, so unlike the rows above it defaults off and carries an optional
  // tester allowlist (see feature-allowlist.ts).
  const [commandBarEnabled, setCommandBarEnabled] = useState(seed.commandBarEnabled);
  const [commandBarEmails, setCommandBarEmails] = useState(seed.commandBarEmails);
  const [aiPhoneBriefingEmails, setAiPhoneBriefingEmails] = useState(seed.aiPhoneBriefingEmails);
  const [aiDocumentChatEnabled, setAiDocumentChatEnabled] = useState(seed.aiDocumentChatEnabled);
  const [aiDocumentChatEmails, setAiDocumentChatEmails] = useState(seed.aiDocumentChatEmails);
  const [agendaEmailEnabled, setAgendaEmailEnabled] = useState(seed.agendaEmailEnabled);
  // The section an emailed item lands in when the sender named none. Free text
  // matched against the meeting's section titles, not an id — sections are
  // per-meeting rows, so an id would go stale with the meeting it belonged to.
  const [agendaEmailInboxSection, setAgendaEmailInboxSection] = useState(seed.agendaEmailInboxSection);
  // Derived server-side (deployment domain + slug + this district's token), so
  // it is fetched rather than read from the settings map. Null means the
  // deployment has no receiving domain configured.
  const [agendaEmailAddress, setAgendaEmailAddress] = useState<string | null>(null);
  // Separate from the address itself: "not loaded yet", "could not load" and
  // "the platform has no receiving domain" all leave it null, and only the last
  // is something for the district to hear about.
  const [agendaEmailStatus, setAgendaEmailStatus] = useState<"loading" | "ready" | "error">("loading");
  const [addressCopied, setAddressCopied] = useState(false);

  const [saveStatus, setSaveStatus] = useState<"" | "saving" | "saved" | "error">("");
  const [saveError, setSaveError] = useState<string | null>(null);
  // Tells the settings modal whether a save is running or failed, so closing it
  // does not discard an edit that never saved.
  const guard = useSaveGuard();
  const [loaded, setLoaded] = useState(seedSettings !== null);
  // The panel paints as one thing or not at all: the header used to arrive
  // ahead of the content and sit above a loading line, so a cold open read as
  // three separate paints. The gate also holds the mark once it appears, so a
  // load that lands a moment later cannot flash it. See settings-panel-loading.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(loaded);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Highest loadAttempt whose result we have applied. Seeded mounts start at 0
  // so the effect below is a no-op; cold mounts start at -1 until the first GET.
  // Comparing against this — not a live `peekSettingsSnapshot()` — is what
  // stops a save's invalidateSettingsSnapshot() from re-hydrating mid-toggle.
  const hydratedAttemptRef = useRef(seedSettings !== null ? 0 : -1);
  // True while a switch's write is in flight: a second flip waits (see onToggle).
  const toggleInFlightRef = useRef(false);

  useEffect(() => {
    signalRoutePageReady(pathname);
  }, [pathname]);

  const latestDataRef = useRef({ aiEnabled, attachmentAiConsentMode, aiFileDescriptionEnabled, aiFileRenameEnabled, aiAttachmentSummaryEnabled, aiMeetingFeedbackEnabled, aiPodcastEnabled, aiPhoneBriefingEnabled, aiItemSummaryEnabled, aiTargetedReviewEnabled, showSummary, helpAssistantEnabled, commandBarEnabled, commandBarEmails, aiPhoneBriefingEmails, aiDocumentChatEnabled, aiDocumentChatEmails, agendaEmailEnabled, agendaEmailInboxSection });
  useEffect(() => {
    latestDataRef.current = { aiEnabled, attachmentAiConsentMode, aiFileDescriptionEnabled, aiFileRenameEnabled, aiAttachmentSummaryEnabled, aiMeetingFeedbackEnabled, aiPodcastEnabled, aiPhoneBriefingEnabled, aiItemSummaryEnabled, aiTargetedReviewEnabled, showSummary, helpAssistantEnabled, commandBarEnabled, commandBarEmails, aiPhoneBriefingEmails, aiDocumentChatEnabled, aiDocumentChatEmails, agendaEmailEnabled, agendaEmailInboxSection };
  });

  const setterByKey: Record<string, (v: boolean) => void> = {
    aiEnabled: setAiEnabled,
    aiFileDescriptionEnabled: setAiFileDescriptionEnabled,
    aiFileRenameEnabled: setAiFileRenameEnabled,
    aiAttachmentSummaryEnabled: setAiAttachmentSummaryEnabled,
    aiMeetingFeedbackEnabled: setAiMeetingFeedbackEnabled,
    aiPodcastEnabled: setAiPodcastEnabled,
    aiPhoneBriefingEnabled: setAiPhoneBriefingEnabled,
    aiDocumentChatEnabled: setAiDocumentChatEnabled,
    aiItemSummaryEnabled: setAiItemSummaryEnabled,
    aiTargetedReviewEnabled: setAiTargetedReviewEnabled,
    showSummary: setShowSummary,
    helpAssistantEnabled: setHelpAssistantEnabled,
    commandBarEnabled: setCommandBarEnabled,
    agendaEmailEnabled: setAgendaEmailEnabled,
  };

  // Features that send content to a provider, plus the Summary Viewer (menu
  // visibility for reading those summaries). Subordinate to the master switch.
  // Help Assistant and Email to Agenda sit on the master card, file descriptions
  // and attachment summaries on Files and Attachments; the rest are grouped into
  // category cards below so related tools stay together.
  const helpAssistantRow: ToolRow = {
    label: "Help Assistant",
    description: "Let staff ask the in-app help panel a question in their own words.",
    key: "helpAssistantEnabled",
    value: helpAssistantEnabled,
    icon: <CircleHelp className="size-8 shrink-0" strokeWidth={1.5} />,
  };
  const emailToAgendaRow: ToolRow = {
    label: "Email to Agenda",
    description: EMAIL_DESC,
    key: "agendaEmailEnabled",
    value: agendaEmailEnabled,
    icon: <Mail className="size-8 shrink-0" strokeWidth={1.5} />,
  };

  // What AI may do with an uploaded file once the consent mode lets it read
  // one. Description and renaming are two halves of one model call; the
  // summary is a separate, Pro send. Each is its own switch.
  const fileAiRows: ToolRow[] = [
    {
      label: "File renaming",
      description: "AI gives each uploaded file a clear name with the meeting date. Off, the file keeps its own name with personal information removed.",
      key: "aiFileRenameEnabled",
      value: aiFileRenameEnabled,
    },
    {
      label: "File short descriptions",
      description: "AI writes a one-line description of each uploaded file.",
      key: "aiFileDescriptionEnabled",
      value: aiFileDescriptionEnabled,
    },
    {
      label: "File long summaries",
      description: "AI writes a longer summary of each file in the background, used by the board summary, podcast and phone briefings.",
      key: "aiAttachmentSummaryEnabled",
      value: aiAttachmentSummaryEnabled,
    },
  ];

  // Reviews: the agenda review, then (rendered between them, from its own
  // component) the minutes review, then the per-item targeted reviews.
  const reviewRows: ToolRow[] = [
    { label: "AI Quality Agenda Review", description: "Have AI check the agenda for issues.", key: "aiMeetingFeedbackEnabled", value: aiMeetingFeedbackEnabled },
    { label: "Targeted Reviews (Beta)", description: "Adds tabs under an agenda item's Private note, each running a focused review of that one item.", key: "aiTargetedReviewEnabled", value: aiTargetedReviewEnabled },
  ].filter((row) => betaGranted(row.key));

  const doItForMeRow: ToolRow = {
    label: "Do It For Me (Beta)",
    description: "Adds a command panel to the sidebar. Type what you want in plain English and AI will try doing it for you.",
    key: "commandBarEnabled",
    value: commandBarEnabled,
    // The same wand the command panel wears in the sidebar.
    icon: <Wand2 className="size-8 shrink-0" strokeWidth={1.5} />,
  };

  const assistantRows: ToolRow[] = [
    // The Summary Maker leads this tile; the Viewer is an option under it (rendered
    // below) rather than a second switch, since it does nothing without summaries.
    { label: "AI Summary Maker (Beta)", description: "Create AI generated summaries of any agenda item.", key: "aiItemSummaryEnabled", value: aiItemSummaryEnabled },
    { label: "Podcast Briefing (Beta)", description: "Create an AI generated podcast of the meeting agenda for board members.", key: "aiPodcastEnabled", value: aiPodcastEnabled },
    { label: "Phone Briefing (Beta)", description: "Board members can ask an AI voice agent to call them about a published agenda.", key: "aiPhoneBriefingEnabled", value: aiPhoneBriefingEnabled },
    {
      label: "Ask This Document (Beta)",
      description:
        "Adds an Ask tab to the file viewer, so board members and staff can ask questions about one PDF and get answers with the page they came from. It reads only files their uploader let AI read, and questions aren't saved.",
      key: "aiDocumentChatEnabled",
      value: aiDocumentChatEnabled,
    },
  ].filter((row) => betaGranted(row.key));

  const toolCategories: { title: string; help: string; rows: ToolRow[]; id: string }[] = [
    {
      id: "reviews",
      title: "Reviews",
      help: "Have AI check the agenda, check a minutes draft against the AI Minutes, and run focused reviews of a single agenda item — legal risk, contract conflicts, teaching & learning gaps, or likely board questions.",
      rows: reviewRows,
    },
    {
      id: "assistants",
      title: "Assistants",
      help: "Agenda helpers that summarize the agenda, narrate it as a podcast, or call a board member about it.",
      rows: assistantRows,
    },
  ];

  const onToggle = useCallback(async (key: string, next: boolean) => {
    // One write at a time (a ref, so a same-tick second click is caught); the
    // switches also disable themselves while `saveStatus` is "saving".
    if (toggleInFlightRef.current) return;
    toggleInFlightRef.current = true;
    setterByKey[key]?.(next);
    latestDataRef.current = { ...latestDataRef.current, [key]: next };
    try {
      if (!(await doSave())) {
        // The write failed: put the switch back rather than leave it showing a
        // choice the server never took. doSave has already shown the error.
        setterByKey[key]?.(!next);
        latestDataRef.current = { ...latestDataRef.current, [key]: !next };
        // Put back: nothing unsaved is left to lose on close.
        guard.saved();
      }
    } finally {
      toggleInFlightRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doSave = async () => {
    const d = latestDataRef.current;
    setSaveStatus("saving");
    setSaveError(null);
    guard.saving();
    try {
      // Any write makes the shared snapshot stale; a panel remounting later
      // in this session would otherwise paint pre-save values. Dropped BEFORE
      // the write so a request that throws after landing still invalidates,
      // and again AFTER it so a concurrent panel mount during the in-flight
      // PUT cannot leave the pre-save payload cached behind us.
      invalidateSettingsSnapshot();
      await api.settings.update({
        aiEnabled: String(d.aiEnabled),
        attachmentAiConsentMode: d.attachmentAiConsentMode,
        aiFileDescriptionEnabled: String(d.aiFileDescriptionEnabled),
        aiFileRenameEnabled: String(d.aiFileRenameEnabled),
        aiAttachmentSummaryEnabled: String(d.aiAttachmentSummaryEnabled),
        aiMeetingFeedbackEnabled: String(d.aiMeetingFeedbackEnabled),
        aiPodcastEnabled: String(d.aiPodcastEnabled),
        aiPhoneBriefingEnabled: String(d.aiPhoneBriefingEnabled),
        aiItemSummaryEnabled: String(d.aiItemSummaryEnabled),
        aiTargetedReviewEnabled: String(d.aiTargetedReviewEnabled),
        showSummary: String(d.showSummary),
        helpAssistantEnabled: String(d.helpAssistantEnabled),
        commandBarEnabled: String(d.commandBarEnabled),
        commandBarEmails: d.commandBarEmails.trim(),
        aiPhoneBriefingEmails: d.aiPhoneBriefingEmails.trim(),
        aiDocumentChatEnabled: String(d.aiDocumentChatEnabled),
        aiDocumentChatEmails: d.aiDocumentChatEmails.trim(),
        agendaEmailEnabled: String(d.agendaEmailEnabled),
        agendaEmailInboxSection: d.agendaEmailInboxSection.trim(),
      });
      invalidateSettingsSnapshot();
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus((s) => s === "saved" ? "" : s), 2000);
      guard.saved();
      return true;
    } catch (err) {
      setSaveStatus("error");
      setTimeout(() => setSaveStatus((s) => s === "error" ? "" : s), 3000);
      setSaveError(err instanceof Error ? err.message : "Save failed");
      guard.failed(err instanceof Error ? err.message : "Save failed");
      return false;
    }
  };

  // Fallback only. A server-rendered / warm snapshot has already seeded every
  // value above, so the common path does no fetch at all; this covers the
  // render that could not produce one and the "Try again" button (bumps
  // loadAttempt). Do not re-enter when a save invalidates the shared cache —
  // that raced the PUT and flickered every toggle back to its prior value.
  useEffect(() => {
    if (!tenantSlug) return;
    if (hydratedAttemptRef.current >= loadAttempt) return;
    let cancelled = false;
    setLoadError(null);
    readSettingsSnapshot(tenantSlug, () => api.settings.get()).then((data) => {
      if (cancelled) return;
      const next = deriveAiToolsSettings(data);
      setAiEnabled(next.aiEnabled);
      setAttachmentAiConsentMode(next.attachmentAiConsentMode);
      setAiFileDescriptionEnabled(next.aiFileDescriptionEnabled);
      setAiFileRenameEnabled(next.aiFileRenameEnabled);
      setAiAttachmentSummaryEnabled(next.aiAttachmentSummaryEnabled);
      setAiMeetingFeedbackEnabled(next.aiMeetingFeedbackEnabled);
      setAiPodcastEnabled(next.aiPodcastEnabled);
      setAiPhoneBriefingEnabled(next.aiPhoneBriefingEnabled);
      setAiItemSummaryEnabled(next.aiItemSummaryEnabled);
      setAiTargetedReviewEnabled(next.aiTargetedReviewEnabled);
      setShowSummary(next.showSummary);
      setHelpAssistantEnabled(next.helpAssistantEnabled);
      setCommandBarEnabled(next.commandBarEnabled);
      setCommandBarEmails(next.commandBarEmails);
      setAiPhoneBriefingEmails(next.aiPhoneBriefingEmails);
      setAiDocumentChatEnabled(next.aiDocumentChatEnabled);
      setAiDocumentChatEmails(next.aiDocumentChatEmails);
      setAgendaEmailEnabled(next.agendaEmailEnabled);
      setAgendaEmailInboxSection(next.agendaEmailInboxSection);
      hydratedAttemptRef.current = loadAttempt;
      setLoaded(true);
    }).catch((err) => {
      if (cancelled) return;
      console.error("[settings/ai-tools] settings load failed:", err);
      setLoadError("Couldn't load settings. Check your connection and reload.");
      // Leave hydratedAttemptRef behind so Try again (loadAttempt++) re-fetches.
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [api, tenantSlug, loadAttempt]);

  // Fetched only once the district has turned the feature on: the GET mints the
  // district's address token as a side effect, and a district that never
  // enables this should not acquire one.
  useEffect(() => {
    if (!tenantSlug || !agendaEmailEnabled) return;
    let cancelled = false;
    api.settings
      .agendaEmail()
      .then((data) => {
        if (cancelled) return;
        setAgendaEmailAddress(data.address);
        setAgendaEmailStatus("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("[settings/ai-tools] agenda email address load failed:", err);
        setAgendaEmailAddress(null);
        setAgendaEmailStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [api, tenantSlug, agendaEmailEnabled]);

  if (role !== "SUPERUSER" && role !== "PLATFORM_ADMIN") {
    return (
      <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
        <p style={{ color: "var(--text-muted)", fontSize: "1.125rem" }}>
          Access denied. Only administrators can view settings.
        </p>
        <Link href={`${prefix}/dashboard`} className="mt-2 inline-block" style={{ color: "var(--primary-500)", fontSize: "1rem" }}>
          &larr; Back to Meetings
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
      {!loadPending && (
        <FadeIn y={-8} className="mb-8">
          <div className="flex items-center justify-between">
            <h1
              className="font-semibold tracking-tight heading-accent"
              style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
            >
              <span className="inline-flex items-center gap-2.5">
                AI Tools
                <ProBadge />
              </span>
            </h1>
            <span
              style={{
                fontSize: "0.875rem",
                color: saveStatus === "saved" ? "var(--success)" : saveStatus === "error" ? "var(--danger)" : saveStatus === "saving" ? "var(--text-light)" : "transparent",
                transition: "color 0.2s",
              }}
            >
              {saveStatus === "saving" ? "Saving..." : saveStatus === "saved" ? "Saved" : saveStatus === "error" ? "Save failed" : "Saved"}
            </span>
          </div>
          <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
            Turn AI off for the whole district, then choose which tools staff can use —
            minutes, quality reviews, targeted reviews, summaries, and assistants.
          </p>
        </FadeIn>
      )}

      {loadPending ? (
        <SettingsPanelLoading visible={loaderVisible} />
      ) : loadError ? (
        <>
          <p style={{ color: "var(--text-muted)" }}>{loadError}</p>
          <button
            type="button"
            onClick={() => {
              setLoadError(null);
              setLoaded(false);
              setLoadAttempt((n) => n + 1);
            }}
            className="mt-2 text-sm font-medium"
            style={{ color: "var(--primary-500)" }}
          >
            Try again
          </button>
        </>
      ) : (
      <>

      {saveError && (
        <div
          role="alert"
          className="rounded-xl p-4 mb-6 flex items-start justify-between gap-4"
          style={{ background: "#fef2f2", border: "1px solid var(--danger)", color: "var(--danger)" }}
        >
          <span style={{ fontSize: "0.9375rem" }}>{saveError}</span>
          <button
            type="button"
            onClick={() => setSaveError(null)}
            aria-label="Dismiss"
            style={{ color: "var(--danger)", fontSize: "1rem", lineHeight: 1 }}
          >
            ✕
          </button>
        </div>
      )}

      <FadeIn delay={0.08}
        data-tour="settings-ai"
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--primary-100)", border: "1px solid var(--primary-200)", boxShadow: "var(--shadow-sm)" }}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
            Artificial Intelligence
            <HelpTooltip text="Turn AI off for the whole district. Every AI tool below follows this switch." />
          </h2>
          <TileSaveButton onSave={doSave} />
        </div>
        <ConfirmDialog
          open={confirmAiOff}
          onCancel={() => setConfirmAiOff(false)}
          title="Turn off AI for the whole district?"
          description={
            <>
              Every AI tool stops working for everyone in the district — summaries, the podcast,
              phone briefings, reviews, the help assistant, the command bar and AI minutes. Your
              individual tool settings are kept, so turning this back on restores them.
            </>
          }
          confirmLabel="Turn off AI"
          confirmTone="warning"
          busyLabel="Turning off…"
          onConfirm={async () => {
            // onToggle puts the switch back and shows the error if the save fails.
            await onToggle("aiEnabled", false);
            setConfirmAiOff(false);
          }}
        />
        {aiNotSetUp ? (
          <div className="flex items-start gap-4" data-setting="aiEnabled">
            <Bot className="size-8 shrink-0" strokeWidth={1.5} style={{ color: "var(--primary-700)" }} aria-hidden="true" />
            <div className="min-w-0">
              <span style={{ fontSize: "0.9375rem", color: "var(--text)", fontWeight: 600 }}>
                AI isn&apos;t set up on this BoardDrive
              </span>
              <p className="mt-0.5" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                Nothing is sent to an AI provider, and uploads keep their own names. To turn AI on, the
                person who runs this BoardDrive adds an AI Gateway key, or switches on the Vercel
                connection, under Platform Settings → AI &amp; Integrations → LLM Provider. These switches appear once
                that is done.
              </p>
              {role === "PLATFORM_ADMIN" && (
                <Link href="/platform/settings/pro" className="mt-2 inline-block" style={{ color: "var(--primary-500)", fontSize: "0.875rem" }}>
                  Open Platform Settings → AI &amp; Integrations
                </Link>
              )}
            </div>
          </div>
        ) : (
        <div className="flex items-center gap-4" data-setting="aiEnabled">
          <button
            type="button"
            role="switch"
            aria-checked={aiEnabled}
            aria-label="Artificial intelligence features"
            disabled={saveStatus === "saving"}
            aria-busy={saveStatus === "saving" || undefined}
            // Turning AI off switches every tool off for everyone in the district,
            // so that direction asks first. Turning it on does not.
            onClick={() => {
              if (aiEnabled) setConfirmAiOff(true);
              else void onToggle("aiEnabled", true);
            }}
            className="relative shrink-0 flex items-center rounded-full transition-colors"
            style={{
              background: aiEnabled ? "#16a34a" : "var(--danger)",
              width: "2.75rem",
              height: "1.5rem",
              padding: "0 0.1875rem",
              cursor: saveStatus === "saving" ? "progress" : "pointer",
            }}
          >
            <span
              className="absolute w-[1.125rem] h-[1.125rem] rounded-full bg-white shadow transition-all"
              style={{ left: aiEnabled ? "calc(100% - 1.3125rem)" : "0.1875rem" }}
            />
          </button>
          <Bot className="size-8 shrink-0" strokeWidth={1.5} style={{ color: "var(--primary-700)" }} aria-hidden="true" />
          <div className="min-w-0">
            <span style={{ fontSize: "0.9375rem", color: "var(--text)", fontWeight: 600 }}>
              Artificial intelligence features
            </span>
            <p className="mt-0.5" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
              {aiEnabled
                ? "On. The tools below can be turned off individually; small helpers (writing review, consent-agenda motions, the minutes date check, the prompt library) follow this switch."
                : "Off. No agenda content, attachment text, or transcript is sent to an AI provider. Every AI tool is turned off with it. Uploads still work; files keep their original names."}
            </p>
          </div>
        </div>
        )}
      </FadeIn>

      {/* Files and Attachments — what AI may do with an uploaded file, and who
          decides that its contents may be read. */}
      {showTools && (
        <FadeIn
          delay={0.1}
          data-tour="settings-ai-files"
          className="rounded-xl p-6 mb-6"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
        >
          <div className="flex items-center justify-between mb-5">
            <h2
              className="font-semibold tracking-widest uppercase flex items-center gap-2"
              style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
            >
              Files and Attachments
              <HelpTooltip text="Choose whether uploaded file contents may be sent to AI for a description, a clearer file name, and (on the paid plan) a summary. Personal information is removed before anything is sent." />
            </h2>
            <TileSaveButton onSave={doSave} />
          </div>
          <p className="mb-3" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
            Who decides whether an uploaded file{"\u2019"}s contents may be summarized by AI for better filenames, descriptions, and summaries.
          </p>
          <div
            role="radiogroup"
            aria-label="Sending attachments to AI"
            data-setting="attachmentAiConsentMode"
            className="grid gap-4 sm:grid-cols-3"
          >
            {([
              {
                value: "always" as const,
                label: "Always send",
                recommended: true,
                hint: "No question on routine public uploads. Private sections still ask.",
                sketch: "always" as const,
              },
              {
                value: "ask" as const,
                label: "Ask on every upload",
                hint: "The person uploading decides per file. One extra step each time.",
                sketch: "ask" as const,
              },
              {
                value: "never" as const,
                label: "Never send",
                hint: "No question asked and no file contents are sent.",
                sketch: "never" as const,
              },
            ]).map((opt) => {
              const selected = attachmentAiConsentMode === opt.value;
              return (
                <label
                  key={opt.value}
                  className="block cursor-pointer rounded-lg p-4 transition-colors"
                  style={{
                    border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                    background: selected ? "var(--primary-50)" : "var(--card)",
                  }}
                >
                  <div className="mb-3">
                    <div className="flex items-center gap-2 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                      <input
                        type="radio"
                        name="attachmentAiConsentMode"
                        value={opt.value}
                        checked={selected}
                        onChange={async () => {
                          // Never turns every file AI switch off. Leaving Never
                          // for Always/Ask turns them back on; moving between
                          // Always and Ask leaves the switches below as they are.
                          const send = opt.value !== "never";
                          const resetSwitches = !send || attachmentAiConsentMode === "never";
                          setAttachmentAiConsentMode(opt.value);
                          latestDataRef.current = {
                            ...latestDataRef.current,
                            attachmentAiConsentMode: opt.value,
                          };
                          if (resetSwitches) {
                            setAiFileDescriptionEnabled(send);
                            setAiFileRenameEnabled(send);
                            setAiAttachmentSummaryEnabled(send);
                            latestDataRef.current = {
                              ...latestDataRef.current,
                              aiFileDescriptionEnabled: send,
                              aiFileRenameEnabled: send,
                              aiAttachmentSummaryEnabled: send,
                            };
                          }
                          await doSave();
                        }}
                      />
                      {opt.label}
                    </div>
                    <div
                      className="mt-0.5 pl-6 font-normal"
                      style={{
                        fontSize: "0.8125rem",
                        color: "var(--text-muted)",
                        // Reserve the same line as "(recommended)" so icon tiles align.
                        visibility: opt.recommended ? "visible" : "hidden",
                      }}
                    >
                      (recommended)
                    </div>
                  </div>
                  <div
                    aria-hidden="true"
                    className="flex items-center justify-center gap-2 rounded-md py-5"
                    style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
                  >
                    {opt.sketch === "always" && (
                      <>
                        <FileText className="size-8" strokeWidth={1.5} style={{ color: "var(--text-muted)" }} />
                        <span style={{ color: "var(--text-light)", fontSize: "1rem" }}>→</span>
                        <Bot className="size-8" strokeWidth={1.5} style={{ color: "var(--primary-700)" }} />
                      </>
                    )}
                    {opt.sketch === "ask" && (
                      <>
                        <FileText className="size-8" strokeWidth={1.5} style={{ color: "var(--text-muted)" }} />
                        <MessageCircleQuestion className="size-8" strokeWidth={1.5} style={{ color: "var(--primary-700)" }} />
                      </>
                    )}
                    {opt.sketch === "never" && (
                      <>
                        <FileText className="size-8" strokeWidth={1.5} style={{ color: "var(--text-muted)" }} />
                        <Ban className="size-8" strokeWidth={1.5} style={{ color: "var(--danger)" }} />
                      </>
                    )}
                  </div>
                  <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                    {opt.hint}
                  </p>
                </label>
              );
            })}
          </div>
          {/* Hidden under Never: nothing is read, so there is nothing to choose. */}
          {attachmentAiConsentMode !== "never" && (
            <div className="space-y-3 mt-6">
              {fileAiRows.map((row) => renderToolRow(row, plan, onToggle, { busy: saveStatus === "saving" }))}
            </div>
          )}
        </FadeIn>
      )}

      {showTools &&
        toolCategories.map((category, i) => (
          <FadeIn
            key={category.id}
            delay={0.1 + i * 0.04}
            data-tour={`settings-ai-${category.id}`}
            className="rounded-xl p-6 mb-6"
            style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
          >
            <div className="flex items-center justify-between mb-5">
              <h2
                className="font-semibold tracking-widest uppercase flex items-center gap-2"
                style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
              >
                {category.title}
                <HelpTooltip text={category.help} />
              </h2>
              <TileSaveButton onSave={doSave} />
            </div>
            <div className="space-y-3">
              {category.rows.map((row) => (
                <Fragment key={row.key}>
                  {renderToolRow(row, plan, onToggle, { showProBadge: false, busy: saveStatus === "saving" })}
                  {/* The minutes review sits right after the agenda review. */}
                  {category.id === "reviews" && row.key === "aiMeetingFeedbackEnabled" && (
                    <MinutesReviewRow initialSettings={seedSettings} />
                  )}
                  {/* The summary page and PDF — useless without summaries, so an
                      option under the maker instead of a switch beside it. */}
                  {row.key === "aiItemSummaryEnabled" && aiItemSummaryEnabled && (
                    <label className="ml-[3.75rem] flex items-start gap-2 cursor-pointer" data-setting="showSummary">
                      <input
                        type="checkbox"
                        checked={showSummary}
                        onChange={(e) => onToggle("showSummary", e.target.checked)}
                        style={{ accentColor: "var(--primary-600)", marginTop: "0.2rem" }}
                      />
                      <span>
                        <span style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
                          Also show the summary page and PDF
                        </span>
                        <p style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                          View a page of all agenda item summaries, and print them as a PDF.
                        </p>
                      </span>
                    </label>
                  )}
                </Fragment>
              ))}
            </div>
            {/* Who sees "Call me" on the dashboard tiles. Only meaningful
                while phone briefings are on, so it appears with the toggle. */}
            {category.id === "assistants" && aiPhoneBriefingEnabled && betaGranted("aiPhoneBriefingEnabled") && (
              <PhoneBriefingAudience
                prefix={prefix}
                value={aiPhoneBriefingEmails}
                onChange={async (next) => {
                  setAiPhoneBriefingEmails(next);
                  latestDataRef.current = { ...latestDataRef.current, aiPhoneBriefingEmails: next };
                  await doSave();
                }}
              />
            )}
            {/* Who sees the Ask tab in the file viewer — same picker, the
                roles the ask route accepts. */}
            {category.id === "assistants" && aiDocumentChatEnabled && betaGranted("aiDocumentChatEnabled") && (
              <PhoneBriefingAudience
                prefix={prefix}
                value={aiDocumentChatEmails}
                roles={DOCUMENT_CHAT_ROLES}
                title="Who can ask about documents"
                everyoneLabel="Everyone who can open the file (board members, admins and staff)"
                featureName="the Ask tab"
                name="document-chat-audience"
                onChange={async (next) => {
                  setAiDocumentChatEmails(next);
                  latestDataRef.current = { ...latestDataRef.current, aiDocumentChatEmails: next };
                  await doSave();
                }}
              />
            )}
          </FadeIn>
        ))}

      {/* Also on Minutes Tools. The card owns its settings, so having it on both
          pages cannot overwrite one with the other's stale copy. Its review switch
          is left to the Reviews tile above (includeReview={false}). */}
      {showTools && <AiMinutesCard initialSettings={seedSettings} showAiOffNote={false} includeReview={false} delay={0.3} />}

      {showTools && (
        <FadeIn
          delay={0.35}
          data-tour="settings-ai-help-email"
          className="rounded-xl p-6 mb-6"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
        >
          <div className="flex items-center justify-between mb-5">
            <h2
              className="font-semibold tracking-widest uppercase flex items-center gap-2"
              style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
            >
              Help and Email
              <HelpTooltip text="Enable the Help Assistant and Email to Agenda." />
            </h2>
            <TileSaveButton onSave={doSave} />
          </div>
          <div className="space-y-3">
            {renderToolRow(helpAssistantRow, plan, onToggle, { showProBadge: false, busy: saveStatus === "saving" })}
            {betaGranted(doItForMeRow.key) && renderToolRow(doItForMeRow, plan, onToggle, { showProBadge: false, busy: saveStatus === "saving" })}
            {/* Tester allowlist for the command panel beta. Only meaningful
                while the toggle above is on, so it appears with it. */}
            {commandBarEnabled && betaGranted(doItForMeRow.key) && (
              <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--border-light)" }}>
                <label
                  htmlFor="command-bar-emails"
                  className="block font-medium mb-1.5"
                  style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}
                >
                  Who sees Do It For Me
                </label>
                <textarea
                  id="command-bar-emails"
                  value={commandBarEmails}
                  onChange={(e) => setCommandBarEmails(e.target.value)}
                  onBlur={doSave}
                  rows={3}
                  placeholder="you@district.org, colleague@district.org&#10;Leave blank for everyone in this district."
                  className="w-full rounded-lg px-3 py-2 transition-colors"
                  style={{
                    border: "1px solid var(--border)",
                    background: "var(--card)",
                    color: "var(--text)",
                    fontSize: "0.9375rem",
                  }}
                />
                <p className="mt-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                  {commandBarEmails.trim()
                    ? "Only these people see the command panel. Everyone else uses the menus as usual."
                    : "Blank — everyone in this district sees the command panel. List addresses to limit it to named testers."}
                </p>
              </div>
            )}
            {renderToolRow(emailToAgendaRow, plan, onToggle, { showProBadge: false, busy: saveStatus === "saving" })}
            {/* The district's intake address and fallback section. Only
                meaningful while Email to Agenda is on, so it appears with it. */}
            {agendaEmailEnabled && (
              <div className="mt-4 pt-4" data-setting="agendaEmail" style={{ borderTop: "1px solid var(--border-light)" }}>
                <span className="flex items-center gap-1.5" style={{ fontSize: "0.9375rem", color: "var(--text)", fontWeight: 600 }}>
                  Your district&rsquo;s agenda address
                  <HelpTooltip text="Email a one-line note to this address and it becomes a draft agenda item on the next unpublished meeting. Only people who already have an account in this district can use it." />
                </span>
                {agendaEmailAddress ? (
                  <div className="mt-2 flex items-center gap-3 flex-wrap">
                    <code
                      className="rounded-lg px-3 py-2"
                      style={{ background: "var(--bg-subtle, #f6f7f9)", border: "1px solid var(--border-light)", fontSize: "0.875rem", color: "var(--text)", wordBreak: "break-all" }}
                    >
                      {agendaEmailAddress}
                    </code>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(agendaEmailAddress);
                          setAddressCopied(true);
                          setTimeout(() => setAddressCopied(false), 2000);
                        } catch {
                          // Clipboard permission denied — the address is on screen
                          // to select by hand, so there is nothing to recover from.
                        }
                      }}
                      className="text-sm font-medium"
                      style={{ color: "var(--primary-600)" }}
                    >
                      {addressCopied ? "Copied" : "Copy"}
                    </button>
                  </div>
                ) : (
                  <p className="mt-2" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                    {agendaEmailStatus === "loading"
                      ? "Loading the address…"
                      : agendaEmailStatus === "error"
                        ? "The address could not be loaded. Reload the page to try again."
                        : "No receiving domain is configured for this deployment yet, so there is no address to hand out. A platform administrator sets one up before this can receive anything."}
                  </p>
                )}
                <p className="mt-2" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                  Treat it as semi-private: anyone who has it can reach the intake endpoint, though only
                  a sender who already has an account here can create anything, and everything created is
                  a draft on an unpublished meeting.
                </p>
                <label
                  htmlFor="agenda-email-inbox-section"
                  className="block font-medium mt-4 mb-1.5"
                  style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}
                >
                  Where items land when the sender doesn&rsquo;t say
                </label>
                <input
                  id="agenda-email-inbox-section"
                  type="text"
                  value={agendaEmailInboxSection}
                  placeholder="e.g. New Business"
                  onChange={(e) => setAgendaEmailInboxSection(e.target.value)}
                  onBlur={doSave}
                  className="w-full max-w-md rounded-lg px-3 py-2"
                  style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text)", fontSize: "0.9375rem" }}
                />
                <p className="mt-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                  A section title, matched against whatever the meeting actually has. Leave it blank to
                  use the meeting&rsquo;s last section.
                </p>
              </div>
            )}
          </div>
        </FadeIn>
      )}

      </>
      )}
    </div>
  );
}
