"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useRole } from "@/lib/role-context";
import { signalRoutePageReady } from "@/lib/route-skeleton";
import { createApi } from "@/lib/api-client";
import { TileSaveButton, ExportSketch, NotesFieldSketch, type SketchLine } from "../settings-shared";
import AiMinutesCard from "../ai-minutes-card";
import BoardDriveFlatMark from "@/components/boarddrive-flat-mark";
import GoogleDriveIcon from "@/components/google-drive-icon";
import { peekSettingsSnapshot, readSettingsSnapshot, invalidateSettingsSnapshot } from "@/lib/settings-snapshot";
import { useSaveGuard } from "@/lib/use-save-guard";
import { FadeIn } from "@/components/fade-in";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import MeetingSpeakersCard from "../meeting/meeting-speakers-card";
import MinutesHeaderCard from "./minutes-header-card";
import { MINUTES_FINISH_IN_SETTING_KEY, type MinutesFinishIn } from "@/lib/minutes/finish-in";
import {
  MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY,
  minutesGoogleDocTargetFrom,
  type MinutesGoogleDocTarget,
} from "@/lib/minutes/google-doc-target";
import { DEFAULT_MOTION_STYLE, isMotionStyle, type MotionStyle } from "@/lib/minutes-sentence";
import type { MinutesSettingsSection, MinutesSettingsSectionId } from "./minutes-settings-sections";

type ExportStyle = "outline" | "narrative";


const SEED_OPTIONS: {
  value: boolean;
  label: string;
  description: string;
  sketch: "blank" | "seeded";
  recommended?: boolean;
}[] = [
  {
    value: false,
    label: "Minutes Start Blank",
    recommended: true,
    description:
      "Empty minutes fields, motions included, stay empty until someone writes in them. Motion and vote boxes still appear wherever the agenda proposes a motion.",
    sketch: "blank",
  },
  {
    value: true,
    label: "Minutes Start with Public Description",
    description:
      "An agenda item or section with no minutes yet shows its public description and proposed motion as the starting text, ready to edit.",
    sketch: "seeded",
  },
];

const FINISH_OPTIONS: {
  value: MinutesFinishIn;
  label: string;
  description: string;
  recommended?: boolean;
}[] = [
  {
    value: "app",
    label: "Finalize in BoardDrive",
    recommended: true,
    description:
      "Editing happens in BoardDrive. This is the best way to ensure there's one copy of record.",
  },
  {
    value: "google",
    label: "Export to Google Docs",
    description:
      "The draft is copied into a Google Doc and editing moves there. Needs the district's Google Drive, or a Google account for the person exporting.",
  },
];

/** One sample line: text segments, the bold ones being the labels and verdict. */
type SampleLine = [text: string, bold?: boolean][];

const GOOGLE_DOC_TARGET_OPTIONS: {
  value: MinutesGoogleDocTarget;
  label: string;
  description: string;
}[] = [
  {
    value: "meeting-folder",
    label: "The meeting's folder in the district Drive",
    description:
      "Kept with the meeting's other files. The Shared Drive owns it, so moving it depends on each person's role there.",
  },
  {
    value: "my-drive",
    label: "A folder in the exporter's own Drive",
    description:
      "They own it and can file it with their other drafts. A Doc that becomes the minutes is shared with the other superusers.",
  },
];

const MOTION_STYLE_OPTIONS: {
  value: MotionStyle;
  label: string;
  description: string;
  sample: SampleLine[];
}[] = [
  {
    value: "lines",
    label: "Lines",
    description: "Who moved and seconded, then the motion in quotation marks, then a line for each kind of vote.",
    sample: [
      [["Ruth Delgado made the following motion, which was seconded by Marcus Chen: \u201Cto approve the bills.\u201D"]],
      [["AYES: ", true], ["Marcus Chen, Ruth Delgado."]],
      [["NAYS: ", true], ["Tom Whitfield."]],
      [["ABSENT: ", true], ["Ellen Alvarez."]],
      [["Motion carried.", true], [" Recorded at 7:26 PM."]],
    ],
  },
  {
    value: "classic",
    label: "Classic",
    description: "Labeled fields: the motion, who moved and seconded, then the ayes and nays on their own line, and the result on the last.",
    sample: [
      [
        ["Motion: ", true], ["to approve the bills. "],
        ["Moved by: ", true], ["Ruth Delgado. "],
        ["Seconded by: ", true], ["Marcus Chen."],
      ],
      [
        ["Ayes: ", true], ["Marcus Chen, Ruth Delgado. "],
        ["Nays: ", true], ["Tom Whitfield. "],
        ["Absent: ", true], ["Ellen Alvarez."],
      ],
      [
        ["Motion carried.", true], [" Recorded at 7:26 PM."],
      ],
    ],
  },
  {
    value: "summary",
    label: "Summary",
    description: "The count, with names only for members who voted nay, abstained or were absent. A unanimous vote is one short line.",
    sample: [
      [["Motion by Ruth Delgado, seconded by Marcus Chen: \u201Cto approve the bills.\u201D"]],
      [["Motion carried", true], [" 2\u20131. "], ["Nays: ", true], ["Tom Whitfield. "], ["Absent: ", true], ["Ellen Alvarez."], [" Recorded at 7:26 PM."]],
    ],
  },
  {
    value: "rollcall",
    label: "Roll call",
    description: "Every member\u2019s vote on a line of its own, in the order the votes were called. For districts that must record each member\u2019s vote.",
    sample: [
      [["Motion by Ruth Delgado, seconded by Marcus Chen: \u201Cto approve the bills.\u201D"]],
      [["Roll call vote:", true]],
      [["Marcus Chen \u2014 "], ["Aye", true]],
      [["Ruth Delgado \u2014 "], ["Aye", true]],
      [["Tom Whitfield \u2014 "], ["Nay", true]],
      [["Ellen Alvarez \u2014 "], ["Absent", true]],
      [["Motion carried", true], [" 2\u20131. Recorded at 7:26 PM."]],
    ],
  },
];

const EXPORT_STYLES: {
  value: ExportStyle;
  label: string;
  description: string;
  lines: SketchLine[];
  recommended?: boolean;
}[] = [
  {
    value: "narrative",
    label: "Narrative",
    recommended: true,
    description:
      "No numbers or letters and no indents. Each section and item title starts a new line.",
    lines: [
      { indent: 0, width: 46, title: true },
      { indent: 0, width: 66, title: true },
      { indent: 0, width: 88 },
      { indent: 0, width: 58 },
      { indent: 0, width: 66, title: true },
      { indent: 0, width: 84 },
      { indent: 0, width: 50, title: true },
      { indent: 0, width: 60, title: true },
      { indent: 0, width: 90 },
    ],
  },
  {
    value: "outline",
    label: "Outline",
    description: "Sections are numbered and items lettered, as on the agenda.",
    lines: [
      { indent: 0, width: 46, title: true, prefix: "1." },
      { indent: 1, width: 66, title: true, prefix: "A." },
      { indent: 1, width: 80 },
      { indent: 1, width: 52 },
      { indent: 1, width: 66, title: true, prefix: "B." },
      { indent: 1, width: 72 },
      { indent: 0, width: 50, title: true, prefix: "2." },
      { indent: 1, width: 60, title: true, prefix: "A." },
      { indent: 1, width: 76 },
    ],
  },
];

/**
 * One settings snapshot → every value this page renders, defaults included.
 * Shared by the server-rendered seed and the fallback fetch so the two cannot
 * disagree; `null` yields the defaults the useState calls used to hardcode.
 */
function deriveMinutesToolsSettings(data: Record<string, string> | null) {
  const d = data ?? {};
  return {
    minutesSeedFromAgenda: d.minutesSeedFromAgenda === "true",
    // Unset means outline — what the export did before the choice existed.
    minutesExportStyle: (d.minutesExportStyle === "narrative" ? "narrative" : "outline") as ExportStyle,
    // Unset means BoardDrive — see getMinutesFinishIn (src/lib/settings.ts).
    minutesFinishIn: (d[MINUTES_FINISH_IN_SETTING_KEY] === "google" ? "google" : "app") as MinutesFinishIn,
    // Unset means the meeting folder — see google-doc-target.ts.
    minutesGoogleDocTarget: minutesGoogleDocTargetFrom(d[MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY]),
    // Unset means lines — see getMinutesMotionStyle (src/lib/settings.ts).
    minutesMotionStyle: isMotionStyle(d.minutesMotionStyle) ? d.minutesMotionStyle : DEFAULT_MOTION_STYLE,
  };
}

export default function MinutesToolsClient({
  initialSettings,
  focus,
}: {
  /** Server-rendered snapshot, or null when this render could not produce one. */
  initialSettings: Record<string, string> | null;
  /**
   * Show just this one setting, under its own heading — the minutes editor's
   * Customize Minutes modal. Unset is the whole panel.
   */
  focus?: MinutesSettingsSection;
}) {
  const shows = (id: MinutesSettingsSectionId) => !focus || focus.id === id;
  const showsDefaults =
    shows("starting-text") || shows("export-location") || shows("export-format") || shows("motion-wording");
  // Between the Defaults card's settings; a focused card holds only one.
  const divider = focus
    ? { className: undefined, style: undefined }
    : { className: "pt-4", style: { borderTop: "1px solid var(--border-light)" } };
  const pathname = usePathname();
  const { role, tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);

  const seedSettings = initialSettings ?? peekSettingsSnapshot(tenantSlug);
  const [seed] = useState(() => deriveMinutesToolsSettings(seedSettings));

  const [minutesSeedFromAgenda, setMinutesSeedFromAgenda] = useState(seed.minutesSeedFromAgenda);
  const [minutesExportStyle, setMinutesExportStyle] = useState<ExportStyle>(seed.minutesExportStyle);
  const [minutesFinishIn, setMinutesFinishIn] = useState<MinutesFinishIn>(seed.minutesFinishIn);
  const [minutesMotionStyle, setMinutesMotionStyle] = useState<MotionStyle>(seed.minutesMotionStyle);
  const [minutesGoogleDocTarget, setMinutesGoogleDocTarget] = useState<MinutesGoogleDocTarget>(
    seed.minutesGoogleDocTarget
  );

  const [saveStatus, setSaveStatus] = useState<"" | "saving" | "saved" | "error">("");
  const [saveError, setSaveError] = useState<string | null>(null);
  // Tells the settings modal whether a save is running or failed, so closing it
  // does not discard an edit that never saved.
  const guard = useSaveGuard();
  const [loaded, setLoaded] = useState(seedSettings !== null);
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(loaded);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Highest loadAttempt whose result we have applied. Seeded mounts start at 0
  // so the effect below is a no-op; cold mounts start at -1 until the first GET.
  // Comparing against this — not a live `peekSettingsSnapshot()` — is what
  // stops a save's invalidateSettingsSnapshot() from re-hydrating mid-toggle.
  const hydratedAttemptRef = useRef(seedSettings !== null ? 0 : -1);

  useEffect(() => {
    signalRoutePageReady(pathname);
  }, [pathname]);

  const latestDataRef = useRef({
    minutesSeedFromAgenda,
    minutesExportStyle,
    minutesFinishIn,
    minutesMotionStyle,
    minutesGoogleDocTarget,
  });
  useEffect(() => {
    latestDataRef.current = {
      minutesSeedFromAgenda,
      minutesExportStyle,
      minutesFinishIn,
      minutesMotionStyle,
      minutesGoogleDocTarget,
    };
  });

  const doSave = async () => {
    const d = latestDataRef.current;
    setSaveStatus("saving");
    setSaveError(null);
    guard.saving();
    try {
      invalidateSettingsSnapshot();
      await api.settings.update({
        minutesSeedFromAgenda: String(d.minutesSeedFromAgenda),
        minutesExportStyle: d.minutesExportStyle,
        [MINUTES_FINISH_IN_SETTING_KEY]: d.minutesFinishIn,
        minutesMotionStyle: d.minutesMotionStyle,
        [MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY]: d.minutesGoogleDocTarget,
      });
      invalidateSettingsSnapshot();
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus((s) => (s === "saved" ? "" : s)), 2000);
      guard.saved();
      return true;
    } catch (err) {
      setSaveStatus("error");
      setTimeout(() => setSaveStatus((s) => (s === "error" ? "" : s)), 3000);
      setSaveError(err instanceof Error ? err.message : "Save failed");
      guard.failed(err instanceof Error ? err.message : "Save failed");
      return false;
    }
  };

  useEffect(() => {
    if (!tenantSlug) return;
    if (hydratedAttemptRef.current >= loadAttempt) return;
    let cancelled = false;
    setLoadError(null);
    readSettingsSnapshot(tenantSlug, () => api.settings.get())
      .then((data) => {
        if (cancelled) return;
        const next = deriveMinutesToolsSettings(data);
        setMinutesSeedFromAgenda(next.minutesSeedFromAgenda);
        setMinutesExportStyle(next.minutesExportStyle);
        setMinutesFinishIn(next.minutesFinishIn);
        setMinutesMotionStyle(next.minutesMotionStyle);
        setMinutesGoogleDocTarget(next.minutesGoogleDocTarget);
        hydratedAttemptRef.current = loadAttempt;
        setLoaded(true);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("[settings/minutes-tools] settings load failed:", err);
        setLoadError("Couldn't load settings. Check your connection and reload.");
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [api, tenantSlug, loadAttempt]);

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
              {focus?.title ?? "Minutes Tools"}
            </h1>
            <span
              style={{
                fontSize: "0.875rem",
                color:
                  saveStatus === "saved"
                    ? "var(--success)"
                    : saveStatus === "error"
                      ? "var(--danger)"
                      : saveStatus === "saving"
                        ? "var(--text-light)"
                        : "transparent",
                transition: "color 0.2s",
              }}
            >
              {saveStatus === "saving"
                ? "Saving..."
                : saveStatus === "saved"
                  ? "Saved"
                  : saveStatus === "error"
                    ? "Save failed"
                    : "Saved"}
            </span>
          </div>
          <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
            {focus?.description ??
              "How your district drafts, edits, and checks meeting minutes — defaults, AI minutes tools, where a finished draft goes, and speakers."}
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

          {showsDefaults && (
          <FadeIn
            delay={0.08}
            data-tour="settings-minutes-defaults"
            className="rounded-xl p-6 mb-6"
            style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
          >
            {!focus && (
              <div className="flex items-center justify-between mb-5">
                <h2
                  className="font-semibold tracking-widest uppercase flex items-center gap-2"
                  style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
                >
                  Defaults
                </h2>
                <TileSaveButton onSave={doSave} />
              </div>
            )}
            <div className="space-y-4">
              {shows("starting-text") && (
              <div data-setting="minutesSeedFromAgenda">
                <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Minutes Capture and Draft Starting Text (Steps 1 & 2)
                </div>
                <div
                  role="radiogroup"
                  aria-label="Minutes Capture and Draft Starting Text (Steps 1 & 2)"
                  className="grid gap-4 sm:grid-cols-2"
                >
                  {SEED_OPTIONS.map((opt) => {
                    const selected = minutesSeedFromAgenda === opt.value;
                    return (
                      <label
                        key={String(opt.value)}
                        className="block cursor-pointer rounded-lg p-4 transition-colors"
                        style={{
                          border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                          background: selected ? "var(--primary-50)" : "var(--card)",
                        }}
                      >
                        <div className="flex items-center gap-2 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                          <input
                            type="radio"
                            name="minutesSeedFromAgenda"
                            value={String(opt.value)}
                            checked={selected}
                            onChange={async () => {
                              setMinutesSeedFromAgenda(opt.value);
                              latestDataRef.current = { ...latestDataRef.current, minutesSeedFromAgenda: opt.value };
                              await doSave();
                            }}
                          />
                          {opt.label}
                          {opt.recommended ? (
                            <span className="font-normal" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                              (recommended)
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-3">
                          <NotesFieldSketch variant={opt.sketch} />
                        </div>
                        <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                          {opt.description}
                        </p>
                      </label>
                    );
                  })}
                </div>
              </div>
              )}
              {shows("export-location") && (
              <div className={divider.className} data-setting={MINUTES_FINISH_IN_SETTING_KEY} style={divider.style}>
                <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Export Minutes Location (Step 3)
                </div>
                <div role="radiogroup" aria-label="Export Minutes Location (Step 3)" className="grid gap-4 sm:grid-cols-2">
                  {FINISH_OPTIONS.map((opt) => {
                    const selected = minutesFinishIn === opt.value;
                    return (
                      <label
                        key={opt.value}
                        className="block cursor-pointer rounded-lg p-4 transition-colors"
                        style={{
                          border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                          background: selected ? "var(--primary-50)" : "var(--card)",
                        }}
                      >
                        <div className="flex items-center gap-2 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                          <input
                            type="radio"
                            name={MINUTES_FINISH_IN_SETTING_KEY}
                            value={opt.value}
                            checked={selected}
                            onChange={async () => {
                              setMinutesFinishIn(opt.value);
                              latestDataRef.current = { ...latestDataRef.current, minutesFinishIn: opt.value };
                              await doSave();
                            }}
                          />
                          {opt.label}
                          {opt.recommended ? (
                            <span className="font-normal" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                              (recommended)
                            </span>
                          ) : null}
                        </div>
                        <div
                          aria-hidden="true"
                          className="mt-3 flex items-center justify-center rounded-md py-5"
                          style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
                        >
                          {opt.value === "app" ? (
                            <BoardDriveFlatMark className="w-10 h-10" />
                          ) : (
                            <GoogleDriveIcon className="w-10 h-10" />
                          )}
                        </div>
                        <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                          {opt.description}
                        </p>
                      </label>
                    );
                  })}
                </div>
              </div>
              )}
              {shows("export-location") && (
              <div className="pt-4" data-setting={MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY}>
                <div className="font-medium mb-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Google Docs Save Location
                </div>
                <p className="mb-2" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                  Where a minutes Google Doc is saved unless the person exporting picks the other option.
                  Applies only when the district keeps its files in Google Drive; otherwise it always goes to
                  the person&apos;s own Drive.
                </p>
                <div role="radiogroup" aria-label="Google Docs Save Location" className="space-y-2">
                  {GOOGLE_DOC_TARGET_OPTIONS.map((opt) => (
                    <label key={opt.value} className="flex items-start gap-2 cursor-pointer" style={{ fontSize: "0.9375rem" }}>
                      <input
                        type="radio"
                        className="mt-1"
                        name={MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY}
                        value={opt.value}
                        checked={minutesGoogleDocTarget === opt.value}
                        onChange={async () => {
                          setMinutesGoogleDocTarget(opt.value);
                          latestDataRef.current = { ...latestDataRef.current, minutesGoogleDocTarget: opt.value };
                          await doSave();
                        }}
                      />
                      <span>
                        <span className="font-medium" style={{ color: "var(--text)" }}>{opt.label}</span>
                        <span className="block" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                          {opt.description}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              )}
              {shows("export-format") && (
              <div className={divider.className} data-setting="minutesExportStyle" style={divider.style}>
                <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Export Minutes Format (Step 3)
                </div>
                <div role="radiogroup" aria-label="Export Minutes Format (Step 3)" className="grid gap-4 sm:grid-cols-2">
                  {EXPORT_STYLES.map((opt) => {
                    const selected = minutesExportStyle === opt.value;
                    return (
                      <label
                        key={opt.value}
                        className="block cursor-pointer rounded-lg p-4 transition-colors"
                        style={{
                          border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                          background: selected ? "var(--primary-50)" : "var(--card)",
                        }}
                      >
                        <div className="flex items-center gap-2 mb-3 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                          <input
                            type="radio"
                            name="minutesExportStyle"
                            value={opt.value}
                            checked={selected}
                            onChange={async () => {
                              setMinutesExportStyle(opt.value);
                              latestDataRef.current = { ...latestDataRef.current, minutesExportStyle: opt.value };
                              await doSave();
                            }}
                          />
                          {opt.label}
                          {opt.recommended ? (
                            <span className="font-normal" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                              (recommended)
                            </span>
                          ) : null}
                        </div>
                        <ExportSketch lines={opt.lines} />
                        <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                          {opt.description}
                        </p>
                      </label>
                    );
                  })}
                </div>
              </div>
              )}
              {shows("motion-wording") && (
              <div className={divider.className} data-setting="minutesMotionStyle" style={divider.style}>
                <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Export Minutes Motion Wording (Step 3)
                </div>
                {/* Stacked, one full-width row per style: the samples are
                    sentences of minutes, and a 2×2 grid squeezed them into
                    narrow tiles. Name and description left, sample right;
                    below sm the sample drops under the description. */}
                <div role="radiogroup" aria-label="Export Minutes Motion Wording (Step 3)" className="flex flex-col gap-3">
                  {MOTION_STYLE_OPTIONS.map((opt) => {
                    const selected = minutesMotionStyle === opt.value;
                    return (
                      <label
                        key={opt.value}
                        className="grid cursor-pointer items-start gap-3 rounded-lg p-4 transition-colors sm:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] sm:gap-5"
                        style={{
                          border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                          background: selected ? "var(--primary-50)" : "var(--card)",
                        }}
                      >
                        <div>
                        <div className="flex items-center gap-2 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                          <input
                            type="radio"
                            name="minutesMotionStyle"
                            value={opt.value}
                            checked={selected}
                            onChange={async () => {
                              setMinutesMotionStyle(opt.value);
                              latestDataRef.current = { ...latestDataRef.current, minutesMotionStyle: opt.value };
                              await doSave();
                            }}
                          />
                          {opt.label}
                        </div>
                        <p className="mt-2 ml-6" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                          {opt.description}
                        </p>
                        </div>
                        <div
                          aria-hidden="true"
                          className="rounded-md px-3 py-2.5"
                          style={{ background: "var(--surface)", border: "1px solid var(--border-light)", fontSize: "0.75rem", lineHeight: 1.45, color: "var(--text)" }}
                        >
                          {opt.sample.map((line, i) => (
                            <p key={i}>
                              {line.map(([text, bold], j) => (
                                <span key={j} style={bold ? { fontWeight: 600 } : undefined}>
                                  {text}
                                </span>
                              ))}
                            </p>
                          ))}
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
              )}
            </div>
          </FadeIn>
          )}

          {/* Owns its own two settings (image + layout) and saves only those. */}
          {shows("header") && <MinutesHeaderCard initialSettings={seedSettings} delay={focus ? 0.08 : 0.14} />}

          {/* Shared with AI Tools — the card owns these three settings and saves only them. */}
          {(shows("ai-maker") || shows("ai-review")) && (
            <AiMinutesCard
              initialSettings={seedSettings}
              delay={focus ? 0.08 : 0.2}
              only={focus?.id === "ai-maker" ? "maker" : focus?.id === "ai-review" ? "review" : undefined}
            />
          )}

          {/* Last: the one card here that is a district roster, not a switch. */}
          {shows("speakers") && <MeetingSpeakersCard />}
        </>
      )}
    </div>
  );
}
