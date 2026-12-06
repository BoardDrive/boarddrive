"use client";

import { Fragment, useState, useEffect, useRef, useMemo, useCallback } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useRole } from "@/lib/role-context";
import { signalRoutePageReady } from "@/lib/route-skeleton";
import { createApi } from "@/lib/api-client";
import { TileSaveButton, renderToolRow, StepSketch, VotesLastSketch, type ToolRow } from "../settings-shared";
import { MotionTrackingDocIcon } from "@/components/icons/motion-tracking-doc-icon";
import {
  parseReviewPreviewAudience,
  REVIEW_PREVIEW_OPTIONS,
  REVIEW_PREVIEW_SETTING_KEY,
  type ReviewPreviewAudience,
} from "@/lib/review-preview";
import { peekSettingsSnapshot, readSettingsSnapshot, invalidateSettingsSnapshot } from "@/lib/settings-snapshot";
import { useSaveGuard } from "@/lib/use-save-guard";
import { FadeIn } from "@/components/fade-in";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import PublicAgendaVisibilityCard from "../public-agenda-visibility-card";
import AccessibilityVendorsCard from "../accessibility-vendors-card";

/**
 * One settings snapshot → every value this page renders, defaults included.
 * Shared by the server-rendered seed and the fallback fetch so the two cannot
 * disagree; `null` yields the defaults the useState calls used to hardcode.
 */
function deriveMeetingToolsSettings(data: Record<string, string> | null) {
  const d = data ?? {};
  // "NONE" = nobody votes last. Anything else (including unset) leaves the
  // toggle on, with "" meaning "use the Board President automatically".
  const votesLast = d.motionVotesLastMemberId ?? "";
  return {
    showMoveToReview: d.showMoveToReview !== "false",
    // Unset, or anything this build does not recognise, is the board
    // president alone — the same coercion the server gate applies.
    reviewPreviewAudience: parseReviewPreviewAudience(d[REVIEW_PREVIEW_SETTING_KEY]),
    showMotionTracking: d.showMotionTracking !== "false",
    votesLastEnabled: votesLast !== "NONE",
    votesLastMemberChoice: votesLast === "NONE" ? "" : votesLast,
  };
}

const WORKFLOW_OPTIONS: {
  value: boolean;
  label: string;
  description: string;
  steps: string[];
}[] = [
  {
    value: true,
    label: "Draft → Review → Publish",
    description:
      "The board president gets an early look before being published to the rest of the board and public.",
    steps: ["Draft", "Review", "Publish"],
  },
  {
    value: false,
    label: "Draft → Publish",
    description: "Publish when ready. No Review step.",
    steps: ["Draft", "Publish"],
  },
];

export default function MeetingToolsClient({
  initialSettings,
}: {
  /** Server-rendered snapshot, or null when this render could not produce one. */
  initialSettings: Record<string, string> | null;
}) {
  const pathname = usePathname();
  const { role, plan, isProEnabled, tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);

  // A warm shared snapshot counts as a server seed: it is the same payload from
  // the same endpoint. Reading it HERE, during render, rather than in the effect
  // below is what removes the settings modal's "Loading settings…" flash — the
  // modal has no server render to pass `initialSettings`, so every panel it
  // opened took the fetch path.
  const seedSettings = initialSettings ?? peekSettingsSnapshot(tenantSlug);

  // Read once, at mount: useState only ever consults its initial value on the
  // first render, and after that the setters own these.
  const [seed] = useState(() => deriveMeetingToolsSettings(seedSettings));
  const [showMoveToReview, setShowMoveToReview] = useState(seed.showMoveToReview);
  // Who sees a meeting in Review. Only meaningful while Move to Review is
  // available, so the picker sits under that row and disappears with it.
  const [reviewPreviewAudience, setReviewPreviewAudience] =
    useState<ReviewPreviewAudience>(seed.reviewPreviewAudience);
  const [showMotionTracking, setShowMotionTracking] = useState(seed.showMotionTracking);
  // Motion tables: who sits on the bottom row and votes last. Off = nobody is
  // pinned and every member rotates through the ★. On + "" = the automatic
  // choice (the sole BOARD_PRESIDENT, when exactly one person holds the role);
  // on + a uuid = that member. Stored in one key as "NONE" / "" / <uuid>, which
  // is what resolveVotesLastMemberId reads on the server.
  const [votesLastEnabled, setVotesLastEnabled] = useState(seed.votesLastEnabled);
  const [votesLastMemberChoice, setVotesLastMemberChoice] = useState(seed.votesLastMemberChoice);
  const [votesLastLoaded, setVotesLastLoaded] = useState(seedSettings !== null);
  const [boardMembers, setBoardMembers] = useState<{ id: string; name: string; role: string | null }[]>([]);
  const [rosterError, setRosterError] = useState<string | null>(null);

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

  const latestDataRef = useRef({ showMoveToReview, reviewPreviewAudience, showMotionTracking, votesLastEnabled, votesLastMemberChoice });
  useEffect(() => {
    latestDataRef.current = { showMoveToReview, reviewPreviewAudience, showMotionTracking, votesLastEnabled, votesLastMemberChoice };
  });

  const setterByKey: Record<string, (v: boolean) => void> = {
    showMoveToReview: setShowMoveToReview,
    showMotionTracking: setShowMotionTracking,
  };

  const motionRows: ToolRow[] = [
    {
      label: "Paper Motion Tracking",
      description: "Print a pdf to record motions, seconds, and roll-call vote results by hand.",
      key: "showMotionTracking",
      value: showMotionTracking,
      icon: <MotionTrackingDocIcon className="size-8 shrink-0" strokeWidth={1.5} />,
    },
  ];

  // What "automatic" resolves to. Mirrors resolveVotesLastMemberId — the role
  // only settles it when exactly one person holds it, since districts hand
  // BOARD_PRESIDENT to several officers for the view permissions it carries.
  // The server is authoritative; this is the explanation shown under the picker.
  const presidents = boardMembers.filter((m) => m.role === "BOARD_PRESIDENT");
  const autoVotesLastLabel =
    presidents.length === 1
      ? `Currently ${presidents[0].name}, from the Board President role.`
      : presidents.length === 0
        ? "No one holds the Board President role, so no one votes last. Pick a member above."
        : `${presidents.length} people hold the Board President role, so it can't say who votes last. Pick a member above.`;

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
        // Held back until the stored value has loaded — saving before then
        // would write the default over whatever the district already chose.
        ...(votesLastLoaded
          ? {
              motionVotesLastMemberId: d.votesLastEnabled ? d.votesLastMemberChoice : "NONE",
            }
          : {}),
        showMoveToReview: String(d.showMoveToReview),
        [REVIEW_PREVIEW_SETTING_KEY]: d.reviewPreviewAudience,
        showMotionTracking: String(d.showMotionTracking),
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
      const next = deriveMeetingToolsSettings(data);
      setShowMoveToReview(next.showMoveToReview);
      setReviewPreviewAudience(next.reviewPreviewAudience);
      setShowMotionTracking(next.showMotionTracking);
      setVotesLastEnabled(next.votesLastEnabled);
      setVotesLastMemberChoice(next.votesLastMemberChoice);
      setVotesLastLoaded(true);
      hydratedAttemptRef.current = loadAttempt;
      setLoaded(true);
    }).catch((err) => {
      if (cancelled) return;
      console.error("[settings/meeting-tools] settings load failed:", err);
      setLoadError("Couldn't load settings. Check your connection and reload.");
      // Leave hydratedAttemptRef behind so Try again (loadAttempt++) re-fetches.
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [api, tenantSlug, loadAttempt]);

  // Board roster for the "votes last" picker. Separate from settings — it lives
  // in users, not the settings table.
  useEffect(() => {
    if (!isProEnabled) return; // motion tracking is Pro-only — nothing to pick for
    let cancelled = false;
    setRosterError(null);
    fetch(`${prefix}/api/members/board`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`roster request failed (${r.status})`);
        return r.json();
      })
      .then((roster) => {
        if (cancelled) return;
        setBoardMembers(Array.isArray(roster?.members) ? roster.members : []);
      })
      .catch((e) => {
        if (cancelled) return;
        console.error("[settings/meeting-tools] board roster load failed:", e);
        setRosterError("Couldn't load the board roster. Reload the page to try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [isProEnabled, prefix]);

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
              Meeting Tools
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
            Control the path to publish, who can see public agendas, and motion tools.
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

      <PublicAgendaVisibilityCard initialSettings={seedSettings} delay={0.08} />

      <FadeIn
        delay={0.12}
        data-tour="settings-tools-availability"
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
      >
        <div className="flex items-center justify-between mb-5">
          <h2
            className="font-semibold tracking-widest uppercase"
            style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
          >
            Workflow
          </h2>
          <TileSaveButton onSave={doSave} />
        </div>
        <div data-setting="showMoveToReview">
          <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Path to publish
          </div>
          <div role="radiogroup" aria-label="Path to publish" className="grid gap-4 sm:grid-cols-2">
            {WORKFLOW_OPTIONS.map((opt) => {
              const selected = showMoveToReview === opt.value;
              return (
                <label
                  key={String(opt.value)}
                  className="block cursor-pointer rounded-lg p-4 transition-colors"
                  style={{
                    border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                    background: selected ? "var(--primary-50)" : "var(--card)",
                  }}
                >
                  <div className="flex items-center gap-2 mb-3 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                    <input
                      type="radio"
                      name="showMoveToReview"
                      value={String(opt.value)}
                      checked={selected}
                      onChange={async () => {
                        setShowMoveToReview(opt.value);
                        latestDataRef.current = { ...latestDataRef.current, showMoveToReview: opt.value };
                        await doSave();
                      }}
                    />
                    {opt.label}
                  </div>
                  <StepSketch steps={opt.steps} />
                  <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                    {opt.description}
                  </p>
                </label>
              );
            })}
          </div>
          <div
            className="mt-4 pt-4"
            data-setting={REVIEW_PREVIEW_SETTING_KEY}
            style={{ borderTop: "1px solid var(--border-light)" }}
          >
            <label
              htmlFor="review-preview-audience"
              className="block font-medium mb-1.5"
              style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}
            >
              Who sees a meeting in Review
            </label>
            <select
              id="review-preview-audience"
              value={reviewPreviewAudience}
              disabled={!showMoveToReview}
              onChange={async (e) => {
                const next = e.target.value as ReviewPreviewAudience;
                setReviewPreviewAudience(next);
                latestDataRef.current = { ...latestDataRef.current, reviewPreviewAudience: next };
                await doSave();
              }}
              className="rounded-lg px-3 py-2"
              style={{
                border: "1px solid var(--border)",
                background: "var(--card)",
                color: "var(--text)",
                fontSize: "0.9375rem",
                minWidth: "16rem",
                opacity: showMoveToReview ? 1 : 0.6,
                cursor: showMoveToReview ? "pointer" : "not-allowed",
              }}
            >
              {REVIEW_PREVIEW_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="mt-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
              {showMoveToReview
                ? REVIEW_PREVIEW_OPTIONS.find((o) => o.value === reviewPreviewAudience)?.description
                : "Not applicable without a Review step."}
            </p>
          </div>
        </div>
      </FadeIn>

      <FadeIn
        delay={0.16}
        data-tour="settings-tools-motions"
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
      >
        <div className="flex items-center justify-between mb-5">
          <h2
            className="font-semibold tracking-widest uppercase"
            style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
          >
            Motions
          </h2>
          <TileSaveButton onSave={doSave} />
        </div>

        <div className="space-y-3">
          {motionRows.map((row) => (
            <Fragment key={row.key}>{renderToolRow(row, plan, onToggle, { busy: saveStatus === "saving" })}</Fragment>
          ))}
        </div>

          {isProEnabled && showMotionTracking && (
            <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--border-light)" }}>
              <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                One member always votes last
              </div>
              <div
                role="radiogroup"
                aria-label="One member always votes last"
                className="grid gap-4 sm:grid-cols-2"
              >
                {(
                  [
                    {
                      value: true,
                      label: "One member always votes last",
                      description:
                        "That member stays on the bottom row. Everyone else rotates through the order above them.",
                      sketch: "pinned" as const,
                    },
                    {
                      value: false,
                      label: "Everyone takes a turn",
                      description: "Calling order rotates through the whole roster. No one is pinned last.",
                      sketch: "rotate" as const,
                    },
                  ] as const
                ).map((opt) => {
                  const selected = votesLastEnabled === opt.value;
                  return (
                    <label
                      key={String(opt.value)}
                      className="block cursor-pointer rounded-lg p-4 transition-colors"
                      style={{
                        border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                        background: selected ? "var(--primary-50)" : "var(--card)",
                      }}
                    >
                      <div className="flex items-center gap-2 mb-3 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                        <input
                          type="radio"
                          name="votesLastEnabled"
                          value={String(opt.value)}
                          checked={selected}
                          onChange={async () => {
                            setVotesLastEnabled(opt.value);
                            latestDataRef.current = { ...latestDataRef.current, votesLastEnabled: opt.value };
                            await doSave();
                          }}
                        />
                        {opt.label}
                      </div>
                      <VotesLastSketch variant={opt.sketch} />
                      <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                        {opt.description}
                      </p>
                    </label>
                  );
                })}
              </div>

              <div className="mt-4">
                <label
                  className="block font-medium mb-1.5"
                  style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}
                >
                  Who always votes last
                </label>
                <select
                  value={votesLastMemberChoice}
                  disabled={!votesLastEnabled}
                  onChange={async (e) => {
                    const next = e.target.value;
                    setVotesLastMemberChoice(next);
                    latestDataRef.current = {
                      ...latestDataRef.current,
                      votesLastMemberChoice: next,
                    };
                    await doSave();
                  }}
                  className="rounded-lg px-3 py-2"
                  style={{
                    border: "1px solid var(--border)",
                    background: "var(--card)",
                    color: "var(--text)",
                    fontSize: "0.9375rem",
                    minWidth: "16rem",
                    opacity: votesLastEnabled ? 1 : 0.6,
                    cursor: votesLastEnabled ? "pointer" : "not-allowed",
                  }}
                >
                  <option value="">Board President (automatic)</option>
                  {[...boardMembers]
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
                {rosterError ? (
                  <p className="mt-1.5" style={{ fontSize: "0.8125rem", color: "var(--danger)" }}>
                    {rosterError}
                  </p>
                ) : !votesLastEnabled ? (
                  <p className="mt-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                    Not applicable when everyone takes a turn.
                  </p>
                ) : boardMembers.length === 0 ? (
                  <p className="mt-1.5" style={{ fontSize: "0.8125rem", color: "var(--danger)" }}>
                    No one on this district has the Board Member or Board President role, so there
                    is nobody to pick. Assign board roles in{" "}
                    <Link href={`${prefix}/admin/users`} style={{ textDecoration: "underline" }}>
                      User Management
                    </Link>
                    .
                  </p>
                ) : votesLastMemberChoice === "" ? (
                  <p
                    className="mt-1.5"
                    style={{
                      fontSize: "0.8125rem",
                      color: presidents.length === 1 ? "var(--text-light)" : "var(--danger)",
                    }}
                  >
                    {autoVotesLastLabel}
                  </p>
                ) : null}
              </div>
            </div>
          )}

        </FadeIn>

      <AccessibilityVendorsCard initialSettings={seedSettings} delay={0.2} />
      </>
      )}
    </div>
  );
}
