"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Globe, Loader2, Lock, ShieldAlert, X } from "lucide-react";
import { HTML_PASTE_MIME, type ItemStatus, type Meeting } from "@/lib/types";
import { ItemPrivacyToggle, ItemStatusToggle } from "@/components/agenda-editor/row-controls";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useRole } from "@/lib/role-context";
import { archiveModeForMeeting, useFreeReleaseBlock, usePublicConfig } from "@/lib/public-config";
import RefusalLinks from "@/components/refusal-links";
import type { ReleasedMeetingRef } from "@/lib/released-meeting";
import type { PrivacyFlag } from "@/lib/attachments/privacy-flags";
import { createApi } from "@/lib/api-client";
import FileFirstPage from "@/components/file-first-page";

/** The privacy check's answer for this meeting; see /api/meetings/[id]/privacy-flags. */
interface PrivacyState {
  enabled: boolean;
  flags: PrivacyFlag[];
  unchecked: number;
}

const PRIVACY_LEVEL_LABEL: Record<PrivacyFlag["level"], string> = {
  high: "Names the person",
  review: "Needs a look",
  unknown: "Not checked",
  pending: "Still checking",
};

/** What the superuser chose in the Board access switches. */
export interface PublishShare {
  summary?: boolean;
  podcast?: boolean;
  reviewCall?: boolean;
}

interface PublishChecklistProps {
  meeting: Meeting;
  /** Which board-facing AI features this district (and user) has switched on. */
  aiItemSummaryEnabled: boolean;
  aiPodcastEnabled: boolean;
  aiPhoneBriefingEnabled: boolean;
  /** `acknowledgePrivacy`: ids of the flagged files the publisher looked at (privacy check beta). */
  onPublish: (share: PublishShare, acknowledgePrivacy: string[]) => Promise<void>;
  /** An attachment's privacy was changed in step 2; keep the editor's copy in step. */
  onAttachmentPrivacyChange?: (attachmentId: string, isPrivate: boolean) => void;
  /** Mark a draft item ready (or back to draft) from step 1; the editor saves it and updates its copy. */
  onItemStatusChange?: (sectionId: string, itemId: string, status: ItemStatus) => Promise<unknown>;
  /** Why the last publish attempt failed; the parent reopens the checklist with it. */
  error?: string | null;
  /** FREE: the meeting holding the district's one release, when that is why the publish was refused. */
  errorReleasedMeeting?: ReleasedMeetingRef | null;
  errorUpgradeUrl?: string | null;
  onClose: () => void;
}

export default function PublishChecklist({
  meeting,
  aiItemSummaryEnabled,
  aiPodcastEnabled,
  aiPhoneBriefingEnabled,
  onPublish,
  onAttachmentPrivacyChange,
  onItemStatusChange,
  error,
  errorReleasedMeeting,
  errorUpgradeUrl,
  onClose,
}: PublishChecklistProps) {
  const [publishing, setPublishing] = useState(false);
  const { tenantSlug, plan } = useRole();
  const publicConfig = usePublicConfig(tenantSlug ? `/${tenantSlug}` : "");
  // Self-serve districts start hidden and are no longer asked at signup, so
  // this is where they find out — at the moment "publish" would otherwise read
  // as "post for the public". Off while the config loads, so a district that
  // does publish publicly never sees it flash.
  // Per meeting: on FREE, the meeting being released gets the chosen mode.
  const archiveMode = archiveModeForMeeting(publicConfig, plan, meeting.id);
  const hiddenFromPublic = archiveMode === "hidden";
  // FREE's one release is already spent on another meeting: this publish will
  // be refused. Say so now, name the meeting, and don't offer a button that
  // can only fail. The server stays the authority.
  const releaseBlock = useFreeReleaseBlock(meeting);
  const billingUrl = `${tenantSlug ? `/${tenantSlug}` : ""}/admin/settings/billing`;
  const pdfOnly = archiveMode === "pdf";
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);
  const fileUrl = (id: string) => `${tenantSlug ? `/${tenantSlug}` : ""}/api/attachments/${id}/file`;

  // The attachment privacy check (beta). Asked for on open, and again after a
  // file changes privacy here. The publish route applies the same rule and
  // refuses without the acknowledgement, so a failed read here only costs the
  // early warning, never the check.
  const [privacy, setPrivacy] = useState<PrivacyState | null>(null);
  const [privacyLoading, setPrivacyLoading] = useState(true);
  // Flagged files someone looked at and chose to keep public. These are what
  // the publish route records as acknowledged (by whom, and when).
  const [keptPublic, setKeptPublic] = useState<Record<string, boolean>>({});
  // Every flag seen while the dialog is open, so a file made private keeps
  // its reason on screen after the server stops listing it.
  const [seenFlags, setSeenFlags] = useState<Record<string, PrivacyFlag>>({});
  const fetchPrivacy = useCallback(async (): Promise<PrivacyState | null> => {
    try {
      const res = await fetch(`${tenantSlug ? `/${tenantSlug}` : ""}/api/meetings/${meeting.id}/privacy-flags`);
      return res.ok ? ((await res.json()) as PrivacyState) : null;
    } catch (err) {
      console.error("[/api/meetings/privacy-flags] failed:", err);
      return null;
    }
  }, [meeting.id, tenantSlug]);
  const applyPrivacy = useCallback((next: PrivacyState | null) => {
    setPrivacy(next);
    const flags = next?.enabled ? next.flags : [];
    setSeenFlags((seen) => ({ ...seen, ...Object.fromEntries(flags.map((f) => [f.attachmentId, f])) }));
    // A decision stands only for a file still on the list.
    setKeptPublic((k) => Object.fromEntries(flags.filter((f) => k[f.attachmentId]).map((f) => [f.attachmentId, true])));
    setPrivacyLoading(false);
  }, []);
  useEffect(() => {
    let live = true;
    void fetchPrivacy().then((next) => {
      if (live) applyPrivacy(next);
    });
    return () => {
      live = false;
    };
  }, [fetchPrivacy, applyPrivacy]);
  const recheckPrivacy = async () => {
    if (privacyLoading) return;
    setPrivacyLoading(true);
    applyPrivacy(await fetchPrivacy());
  };

  const publicFlags = useMemo(() => (privacy?.enabled ? privacy.flags : []), [privacy]);
  const undecidedFlags = publicFlags.filter((f) => !keptPublic[f.attachmentId]);

  // Every file on the agenda, in agenda order, with what decides its privacy.
  const files = meeting.sections.flatMap((section) =>
    section.items.flatMap((item) =>
      item.attachments.map((a) => ({
        a,
        section,
        item,
        // A private section or item hides its files whatever the file says.
        inheritedPrivate: section.isPrivate ? "section" : item.isPrivate ? "item" : null,
        isPrivate: section.isPrivate || item.isPrivate || a.isPrivate,
      })),
    ),
  );
  type FileRow = (typeof files)[number];
  // Every file the check flagged while the dialog was open, decided or not,
  // so a row never drops out of the list once it is made private.
  const flaggedRows = files.filter((r) => seenFlags[r.a.id]);
  const publicRows = files.filter((r) => !r.isPrivate);
  const privateRows = files.filter((r) => r.isPrivate);

  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [switchErrors, setSwitchErrors] = useState<Record<string, string>>({});
  /** After a decision, move on to the next flagged file still waiting for one. */
  const showNextUndecided = (afterId: string) => {
    const next = undecidedFlags.find((f) => f.attachmentId !== afterId);
    if (next) setSelectedId(next.attachmentId);
  };
  const setFilePrivate = async (r: FileRow, next: boolean) => {
    if (switchingId) return;
    const id = r.a.id;
    setSwitchingId(id);
    setSwitchErrors(({ [id]: _cleared, ...rest }) => rest);
    try {
      await api.attachments.update(meeting.id, r.section.id, r.item.id, id, { isPrivate: next });
      onAttachmentPrivacyChange?.(id, next);
      // Back to public is back to undecided: nobody has said it can be posted.
      setKeptPublic(({ [id]: _cleared, ...rest }) => rest);
      if (next && seenFlags[id]) showNextUndecided(id);
      // A file made public may itself be flagged; ask the server, which is
      // what the publish route will ask too.
      applyPrivacy(await fetchPrivacy());
    } catch (err) {
      setSwitchErrors((e) => ({
        ...e,
        [id]: err instanceof Error ? err.message : "Couldn't change this file. Try again.",
      }));
    } finally {
      setSwitchingId(null);
    }
  };
  const keepPublic = (id: string, keep: boolean) => {
    setKeptPublic((k) => {
      if (keep) return { ...k, [id]: true };
      const { [id]: _cleared, ...rest } = k;
      return rest;
    });
    if (keep) showNextUndecided(id);
  };

  const allItems = meeting.sections.flatMap((s) => s.items);

  // Publish both generates and shares, so a switch means "share with the board
  // when it is ready". A piece that already exists keeps its current setting;
  // one that does not yet exist starts on, which is what publishing has always
  // done. Nothing is saved until Publish.
  const hasSummary = allItems.some((i) => !!i.itemSummary?.trim());
  const hasPodcast = !!meeting.podcastAudioDriveId;
  const [shareSummary, setShareSummary] = useState(
    hasSummary ? meeting.aiSummaryVisibleToBoard ?? false : true
  );
  const [sharePodcast, setSharePodcast] = useState(
    hasPodcast ? meeting.podcastAudioVisibleToBoard ?? false : true
  );
  const [shareReviewCall, setShareReviewCall] = useState(meeting.phoneBriefingVisibleToBoard !== false);
  const boardSwitches = [
    { show: aiItemSummaryEnabled, label: "AI Summary", on: shareSummary, set: setShareSummary },
    { show: aiPodcastEnabled, label: "Podcast Briefing", on: sharePodcast, set: setSharePodcast },
    { show: aiPhoneBriefingEnabled, label: "Phone Briefing", on: shareReviewCall, set: setShareReviewCall },
  ].filter((row) => row.show);

  // The items that were drafts when the dialog opened stay listed after they
  // are marked ready, so a row never jumps out from under the pointer.
  const [draftIdsAtOpen] = useState(() => new Set(allItems.filter((i) => i.status === "DRAFT").map((i) => i.id)));
  const listedDrafts = meeting.sections.flatMap((section) =>
    section.items.filter((i) => draftIdsAtOpen.has(i.id)).map((item) => ({ section, item })),
  );
  const draftItems = allItems.filter((i) => i.status === "DRAFT");
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
  const toggleItemReady = async (sectionId: string, itemId: string, ready: boolean) => {
    if (!onItemStatusChange || statusBusyId) return;
    setStatusBusyId(itemId);
    try {
      await onItemStatusChange(sectionId, itemId, ready ? "READY_TO_PUBLISH" : "DRAFT");
    } finally {
      setStatusBusyId(null);
    }
  };

  // The checklist (left column) picks what the middle column lists. Until
  // someone picks, it opens on the first thing that blocks publishing.
  type Category = "drafts" | "flagged" | "public" | "private";
  const [pickedCategory, setPickedCategory] = useState<Category | null>(null);
  const showFlagged = privacyLoading || !!privacy?.enabled;
  const category: Category =
    pickedCategory ??
    (draftItems.length > 0 ? "drafts" : undecidedFlags.length > 0 ? "flagged" : "public");
  const categoryRows: FileRow[] =
    category === "flagged" ? flaggedRows : category === "public" ? publicRows : category === "private" ? privateRows : [];
  const pickCategory = (c: Category) => {
    setPickedCategory(c);
    setSelectedId(null);
  };
  // The file open in the preview shelf, if any. It stays open when a privacy
  // switch moves the file to the other list; changing list closes it.
  const selected = selectedId ? files.find((r) => r.a.id === selectedId) ?? null : null;

  // Every draft item blocks (the route refuses them), and so does every
  // flagged file still waiting for a decision.
  const blockers = (draftItems.length > 0 ? 1 : 0) + undecidedFlags.length;
  const criticalsPassed = blockers === 0;

  const handlePublish = () => {
    if (publishing) return;
    // Parent closes this checklist and opens the shared status notice dialog;
    // don't keep a local pending UI here or it covers that handoff.
    setPublishing(true);
    const share: PublishShare = {};
    if (aiItemSummaryEnabled) share.summary = shareSummary;
    if (aiPodcastEnabled) share.podcast = sharePodcast;
    if (aiPhoneBriefingEnabled) share.reviewCall = shareReviewCall;
    const acknowledgePrivacy = publicFlags.filter((f) => keptPublic[f.attachmentId]).map((f) => f.attachmentId);
    void onPublish(share, acknowledgePrivacy).finally(() => setPublishing(false));
  };

  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const meetingLine = [
    new Date(meeting.date + "T00:00:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" }),
    meeting.time,
    meeting.location,
  ].filter(Boolean).join(" · ");

  /** One file's state, in the words the list and the decision bar use. */
  const fileState = (r: FileRow) => {
    const flag = seenFlags[r.a.id];
    const stillFlagged = publicFlags.some((f) => f.attachmentId === r.a.id);
    if (stillFlagged && keptPublic[r.a.id]) return { tag: "KEPT PUBLIC", color: "var(--success)", bg: "var(--success-bg, #dcfce7)" };
    if (stillFlagged) return { tag: "DECIDE", color: "var(--danger)", bg: "var(--danger-bg)" };
    if (r.isPrivate) return { tag: flag ? "MADE PRIVATE" : "PRIVATE", color: "var(--private)", bg: "var(--private-bg)" };
    return { tag: "PUBLIC", color: "var(--info)", bg: "var(--info-bg)" };
  };

  const fileButton = (r: FileRow) => {
    const isSel = selected?.a.id === r.a.id;
    // A pill only where public access still needs (or got) a decision; the
    // list a file sits in already says public or private.
    const stillFlagged = publicFlags.some((f) => f.attachmentId === r.a.id);
    const s = stillFlagged ? fileState(r) : null;
    const name = r.a.fileName || "(unnamed)";
    return (
      <li key={r.a.id}>
        <button
          type="button"
          aria-current={isSel ? "true" : undefined}
          aria-label={`Preview ${name}`}
          title={name}
          onClick={() => setSelectedId(r.a.id)}
          className="w-full text-left rounded-md px-2.5 py-1.5 flex items-center gap-2 transition-colors hover:bg-[var(--surface)]"
          style={{
            background: isSel ? "var(--primary-50, #eef2ff)" : "transparent",
          }}
        >
          {r.isPrivate ? (
            <Lock className="size-4 shrink-0" aria-label="Private" style={{ color: "var(--private, #9f1239)" }} />
          ) : (
            <Globe className="size-4 shrink-0" aria-label="Public" style={{ color: "var(--success)" }} />
          )}
          <span className="flex-1 min-w-0 truncate" style={{ fontSize: "0.875rem", color: "var(--text)" }}>
            {name}
          </span>
          {s && (
            <span
              className="shrink-0 rounded px-1.5 py-0.5 font-semibold"
              style={{ fontSize: "0.625rem", letterSpacing: "0.04em", color: s.color, background: s.bg }}
            >
              {s.tag}
            </span>
          )}
        </button>
      </li>
    );
  };

  // The open list's files, grouped under their item in agenda order.
  const groups: { key: string; label: string; rows: FileRow[] }[] = [];
  for (const r of categoryRows) {
    const last = groups[groups.length - 1];
    if (last?.key === r.item.id) last.rows.push(r);
    else groups.push({ key: r.item.id, label: `${r.section.title} › ${r.item.title || "(untitled)"}`, rows: [r] });
  }

  /**
   * One checklist row. `attention` rows (drafts, undecided flags) block
   * publishing and turn red with a count; the file lists just count.
   */
  const checklistRow = (
    c: Category,
    label: string,
    detail: string,
    state: "done" | "attention" | "info" | "loading",
    count?: number,
  ) => {
    const isSel = category === c;
    return (
      <li key={c}>
        <button
          type="button"
          aria-current={isSel ? "true" : undefined}
          onClick={() => pickCategory(c)}
          className="w-full text-left rounded-lg px-3 py-2.5 flex items-center gap-2.5 transition-colors hover:bg-[var(--surface)]"
          style={{
            background: isSel ? "var(--primary-50, #eef2ff)" : "transparent",
          }}
        >
          <span
            aria-hidden
            className="flex items-center justify-center rounded-full shrink-0 font-semibold"
            style={{
              width: 22,
              height: 22,
              fontSize: "0.6875rem",
              color: state === "done" ? "white" : state === "attention" ? "white" : "var(--text-muted)",
              background: state === "done" ? "var(--success)" : state === "attention" ? "var(--danger)" : "var(--surface)",
              border: state === "info" || state === "loading" ? "1px solid var(--border)" : "none",
            }}
          >
            {state === "done" ? (
              <Check className="size-3.5" strokeWidth={3} />
            ) : state === "loading" ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              count ?? ""
            )}
          </span>
          <span className="flex-1 min-w-0 flex flex-col">
            <span className="font-semibold" style={{ fontSize: "0.875rem", color: "var(--text)" }}>
              {label}
              <span className="sr-only">{state === "done" ? " (done)" : state === "attention" ? " (needs attention)" : ""}</span>
            </span>
            <span style={{ fontSize: "0.75rem", color: state === "attention" ? "var(--danger)" : "var(--text-muted)" }}>
              {detail}
            </span>
          </span>
        </button>
      </li>
    );
  };

  const listTitle: Record<Category, string> = {
    drafts: "Draft items",
    flagged: "Flagged by the privacy check",
    public: "Public files",
    private: "Private files",
  };
  const listHint: Record<Category, string> = {
    drafts: "Draft items can't be published. Mark each one ready.",
    flagged: "Look at each one, then make it private or keep it public.",
    public: "Posted with the agenda for anyone to open.",
    private: "Seen by the board and admins only.",
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !publishing) onClose(); }}>
      <DialogContent
        className="max-w-5xl p-0"
        onEscapeKeyDown={(e) => {
          // Esc closes the preview shelf first, then the dialog.
          if (selected) {
            e.preventDefault();
            setSelectedId(null);
          }
        }}
      >
        <DialogHeader className="px-6 py-5 border-b border-border text-left space-y-1">
          <DialogTitle className="text-2xl text-primary" style={{ fontFamily: "var(--font-display)" }}>
            Publish Meeting
          </DialogTitle>
          <DialogDescription className="text-base">{meetingLine}</DialogDescription>
          {hiddenFromPublic && (
            <p className="text-sm" style={{ color: "var(--text-muted)" }}>
              Only signed-in users can see published agendas — the public can&rsquo;t. Change
              this in Settings › Meeting Tools › Public Agenda Visibility.
            </p>
          )}
          {pdfOnly && (
            <p className="text-sm" style={{ color: "var(--text-muted)" }}>
              The public will see this meeting in your archive with its agenda PDF only — not the
              agenda page, attachments or minutes. Change this in Settings › Meeting Tools › Public
              Agenda Visibility.
            </p>
          )}
        </DialogHeader>

        <div className="flex" style={{ height: "580px" }}>
          {/* Left: the checklist. Each row opens its list in the middle column. */}
          <nav
            aria-label="Publishing checklist"
            className="flex flex-col shrink-0"
            style={{ width: 250, borderRight: "1px solid var(--border-light)", background: "var(--card, #ffffff)" }}
          >
            <ul className="flex-1 min-h-0 flex flex-col gap-1 p-3" style={{ overflowY: "auto" }}>
              {checklistRow(
                "drafts",
                "Draft items",
                draftItems.length > 0 ? `${plural(draftItems.length, "item")} to mark ready` : `All ${plural(allItems.length, "item")} ready`,
                draftItems.length > 0 ? "attention" : "done",
                draftItems.length,
              )}
              {showFlagged &&
                checklistRow(
                  "flagged",
                  "Flagged files",
                  privacyLoading
                    ? "Checking files…"
                    : undecidedFlags.length > 0
                      ? `${plural(undecidedFlags.length, "file")} to decide`
                      : flaggedRows.length > 0
                        ? `All ${plural(flaggedRows.length, "file")} decided`
                        : "Nothing flagged",
                  privacyLoading ? "loading" : undecidedFlags.length > 0 ? "attention" : "done",
                  undecidedFlags.length,
                )}
              {checklistRow("public", "Public files", "Posted with the agenda", "info", publicRows.length)}
              {checklistRow("private", "Private files", "Board and admins only", "info", privateRows.length)}
            </ul>

            {/* What the board can use once this is published */}
            {boardSwitches.length > 0 && (
              <section className="shrink-0 p-4 flex flex-col gap-2" style={{ borderTop: "1px solid var(--border-light)" }}>
                <h3 className="font-semibold" style={{ fontSize: "0.875rem", color: "var(--text)" }}>
                  Share with the board
                </h3>
                <div className="flex flex-col gap-2">
                  {boardSwitches.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-2">
                      <span style={{ color: "var(--text)", fontSize: "0.8125rem" }}>{row.label}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={row.on}
                        aria-label={`Share ${row.label} with the board`}
                        onClick={() => row.set(!row.on)}
                        className="relative flex shrink-0 items-center rounded-full transition-colors"
                        style={{
                          background: row.on ? "#16a34a" : "var(--border)",
                          width: "2.25rem",
                          height: "1.25rem",
                          padding: "0 0.15rem",
                        }}
                      >
                        <span
                          className="absolute rounded-full bg-white shadow transition-all"
                          style={{
                            width: "0.9rem",
                            height: "0.9rem",
                            left: row.on ? "calc(100% - 1.05rem)" : "0.15rem",
                          }}
                        />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </nav>

          {/* Middle: what the chosen checklist row covers. */}
          <section
            aria-label={listTitle[category]}
            className="flex-1 min-w-0 flex flex-col"
            style={{ background: "var(--card, #ffffff)" }}
          >
            <div className="shrink-0 px-4 pt-4 pb-2 flex items-start gap-2">
              <div className="flex-1 min-w-0">
                <h3 className="font-semibold" style={{ fontSize: "0.9375rem", color: "var(--text)" }}>
                  {listTitle[category]}
                </h3>
                <p style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>{listHint[category]}</p>
              </div>
              {category === "flagged" && publicFlags.some((f) => f.level === "pending") && (
                <Button variant="outline" size="sm" loading={privacyLoading} onClick={() => void recheckPrivacy()}>
                  Check again
                </Button>
              )}
            </div>
            <div className="flex-1 min-h-0 px-2 pb-4 flex flex-col gap-3" style={{ overflowY: "auto" }}>
              {category === "drafts" ? (
                listedDrafts.length > 0 ? (
                  <ul className="flex flex-col px-2">
                    {listedDrafts.map(({ section, item }) => (
                      <li key={item.id} className="flex items-center gap-2 py-2" style={{ borderBottom: "1px solid var(--border-light)" }}>
                        <span className="flex-1 min-w-0 flex flex-col">
                          <span className="line-clamp-2" style={{ fontSize: "0.8125rem", color: "var(--text)" }}>
                            {item.title || "(untitled)"}
                          </span>
                          <span className="truncate" style={{ fontSize: "0.6875rem", color: "var(--text-muted)" }}>
                            {section.title}
                          </span>
                        </span>
                        <ItemStatusToggle
                          ready={item.status === "READY_TO_PUBLISH"}
                          disabled={!onItemStatusChange || statusBusyId === item.id}
                          onToggle={() => void toggleItemReady(section.id, item.id, item.status !== "READY_TO_PUBLISH")}
                          aria-label={`${item.title || "Item"}: mark ready to publish`}
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-2" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                    No draft items. Every item is ready to publish.
                  </p>
                )
              ) : (
                <>
                  {groups.map((g) => (
                    <div key={g.key} className="flex flex-col gap-0.5">
                      <h4 className="px-2.5 truncate font-medium" style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                        {g.label}
                      </h4>
                      <ul className="flex flex-col">{g.rows.map(fileButton)}</ul>
                    </div>
                  ))}
                  {groups.length === 0 && (
                    <p className="px-2.5" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                      {category === "flagged"
                        ? privacyLoading
                          ? "Checking files…"
                          : "The privacy check didn't flag any public file."
                        : category === "public"
                          ? "No public files."
                          : "No private files."}
                    </p>
                  )}
                  {category === "flagged" && privacy?.enabled && privacy.unchecked > 0 && (
                    <p className="px-2.5" style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                      {plural(privacy.unchecked, "older file")} {privacy.unchecked === 1 ? "was" : "were"} uploaded before the privacy check and {privacy.unchecked === 1 ? "wasn’t" : "weren’t"} checked.
                    </p>
                  )}
                </>
              )}
            </div>
          </section>

        </div>

        {releaseBlock ? (
          <p
            role="alert"
            className="mx-6 mt-3 rounded-lg px-3 py-2"
            style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "0.875rem" }}
          >
            {releaseBlock.message}
            <RefusalLinks releasedMeeting={releaseBlock.released} upgradeUrl={billingUrl} />
          </p>
        ) : (
          error && (
            <p
              role="alert"
              className="mx-6 mt-3 rounded-lg px-3 py-2"
              style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "0.875rem" }}
            >
              {error}
              <RefusalLinks releasedMeeting={errorReleasedMeeting} upgradeUrl={errorUpgradeUrl} />
            </p>
          )
        )}

        <DialogFooter className="px-6 py-4 border-t border-border sm:justify-between items-center gap-3">
          <span style={{ fontSize: "0.875rem", color: criticalsPassed ? "var(--text-muted)" : "var(--danger)" }}>
            {privacyLoading
              ? "Checking attachments…"
              : criticalsPassed
                ? "Ready to publish"
                : `${plural(blockers, "thing")} need${blockers === 1 ? "s" : ""} attention before publishing`}
          </span>
          <div className="flex gap-3">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              onClick={handlePublish}
              disabled={!criticalsPassed || publishing || !!releaseBlock || privacyLoading}
              className="text-white bg-success hover:opacity-90 active:scale-[0.97] transition-transform"
            >
              Publish Meeting
            </Button>
          </div>
        </DialogFooter>
          {/* Preview shelf: slides in over the whole dialog side (header,
          list and footer) when a file is clicked, so its × is the only close in sight (not Cancel). */}
          {selected && (
          <aside
            aria-label="File preview"
            className="absolute inset-y-0 right-0 z-10 flex flex-col animate-in slide-in-from-right duration-200"
            style={{
              width: 600,
              maxWidth: "100%",
              background: "var(--card, #ffffff)",
              borderLeft: "1px solid var(--border)",
              boxShadow: "-12px 0 24px -12px rgba(15, 23, 42, 0.25)",
            }}
          >
            {(
              (() => {
                const r = selected;
                const id = r.a.id;
                const flag = seenFlags[id];
                const stillFlagged = publicFlags.some((f) => f.attachmentId === id);
                const isKept = stillFlagged && !!keptPublic[id];
                const busy = switchingId === id;
                // Links ("text/html") and pastes have no file; see document-viewer.tsx.
                const hasFile = r.a.mimeType !== "text/html" && r.a.mimeType !== HTML_PASTE_MIME;
                const headline = stillFlagged
                  ? isKept
                    ? "Kept public — your name is recorded when you publish"
                    : flag.reasons[0] ?? PRIVACY_LEVEL_LABEL[flag.level]
                  : flag && r.isPrivate
                    ? `Flagged: ${flag.reasons[0] ?? PRIVACY_LEVEL_LABEL[flag.level]} · now private`
                    : null;
                return (
                  <>
                    <div className="shrink-0 flex items-center gap-2 pl-5 pr-2 py-2" style={{ borderBottom: "1px solid var(--border-light)" }}>
                      <span className="flex-1 min-w-0 truncate font-semibold" style={{ fontSize: "0.875rem", color: "var(--text)" }}>
                        Preview
                      </span>
                      <Button variant="ghost" size="icon" aria-label="Close preview" onClick={() => setSelectedId(null)}>
                        <X className="size-4" />
                      </Button>
                    </div>
                    <div className="flex-1 min-h-0 flex justify-center px-6 pt-5" style={{ background: "var(--surface)", overflowY: "auto" }}>
                      {hasFile ? (
                        <a
                          href={fileUrl(id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open the whole file"
                          className="self-start transition-opacity hover:opacity-90"
                        >
                          <FileFirstPage key={id} url={fileUrl(id)} mimeType={r.a.mimeType} fileName={r.a.fileName} width={440} />
                        </a>
                      ) : (
                        <p className="self-center" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
                          {r.a.mimeType === "text/html" ? "A link — there is no file to preview." : "Pasted text — there is no file to preview."}
                        </p>
                      )}
                    </div>
                    <div className="shrink-0 px-6 py-4 flex flex-col gap-3" style={{ borderTop: "1px solid var(--border-light)" }}>
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <span className="font-semibold line-clamp-2 break-words" style={{ fontSize: "0.9375rem", color: "var(--text)" }}>
                          {r.a.fileName || "(unnamed)"}
                        </span>
                        <span style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                          {r.section.title} › {r.item.title}
                          {hasFile && (
                            <>
                              {" · "}
                              <a href={fileUrl(id)} target="_blank" rel="noopener noreferrer" className="underline" style={{ color: "var(--primary-700)" }}>
                                Open the whole file
                              </a>
                            </>
                          )}
                        </span>
                      </div>
                      {headline && (
                        <p
                          className="flex items-start gap-2 rounded-md px-3 py-2"
                          style={{
                            fontSize: "0.8125rem",
                            color: stillFlagged && !isKept ? "var(--danger)" : "var(--text-muted)",
                            background: stillFlagged && !isKept ? "var(--danger-bg)" : "var(--surface)",
                          }}
                        >
                          <ShieldAlert className="size-4 shrink-0 mt-0.5" aria-hidden />
                          <span>
                            {headline}
                            {stillFlagged && !isKept && ". Make it private, or confirm it can be posted with the agenda."}
                          </span>
                        </p>
                      )}
                      {switchErrors[id] && (
                        <p role="alert" style={{ fontSize: "0.8125rem", color: "var(--danger)" }}>
                          {switchErrors[id]}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-3">
                        <ItemPrivacyToggle
                          isPrivate={r.isPrivate}
                          locked={!!r.inheritedPrivate || !!switchingId}
                          lockReason={
                            r.inheritedPrivate === "section"
                              ? "Private because its section is private"
                              : r.inheritedPrivate === "item"
                                ? "Private because its item is private"
                                : undefined
                          }
                          onToggle={() => void setFilePrivate(r, !r.a.isPrivate)}
                          aria-label={`${r.a.fileName}: ${r.isPrivate ? "private" : "public"}`}
                        />
                        <span style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                          {busy
                            ? "Saving…"
                            : r.inheritedPrivate
                              ? `Private because its ${r.inheritedPrivate} is private`
                              : r.isPrivate
                                ? "Seen by the board and admins only"
                                : "Posted with the agenda"}
                        </span>
                        {stillFlagged && (
                          <span className="ml-auto">
                            {isKept ? (
                              <Button variant="outline" onClick={() => keepPublic(id, false)}>
                                Undo
                              </Button>
                            ) : (
                              <Button variant="outline" disabled={!!switchingId} onClick={() => keepPublic(id, true)}>
                                I looked — keep public
                              </Button>
                            )}
                          </span>
                        )}
                      </div>
                    </div>
                  </>
                );
              })()
            )}
          </aside>
          )}
      </DialogContent>
    </Dialog>
  );
}
