"use client";

import { useRole } from "@/lib/role-context";
import { FadeIn } from "@/components/fade-in";
import { useSettingsModal } from "@/lib/settings-modal-context";
import { AutosaveCue, TileSaveButton, renderToolRow, ExportSketch, type SketchLine, type ToolRow } from "./settings-shared";
import { useOwnedSettings } from "./use-owned-settings";
import {
  MINUTES_NARRATIVE_LENGTH_OPTIONS,
  MINUTES_NARRATIVE_LENGTH_SETTING_KEY,
  parseMinutesNarrativeLength,
} from "@/lib/minutes-narrative-length";

/**
 * The AI Minutes tile — shown on both Minutes Tools and AI Tools.
 *
 * It owns its settings (`showGenerateNarrative`, `minutesSegmentedEnabled`,
 * `minutesNarrativeLength`, `aiMinutesReviewEnabled`, and
 * `minutesYoutubePlaybackEnabled`): neither page keeps a copy
 * of them or writes them, and a save here sends only these keys. That is what makes showing it on both
 * Minutes Tools and AI Tools safe — a page cannot overwrite the other's toggles
 * with a stale value, because only this card holds them. Each mount reads the
 * shared settings snapshot (the saves invalidate it), so opening the other page
 * shows what was just set.
 */

/**
 * What AI Minute Maker hands back. The key it writes is `minutesSegmentedEnabled`
 * ("three versions"); `false` is the one-version run it has always done.
 */
const AI_OUTPUT_OPTIONS: {
  value: "one" | "three";
  label: string;
  description: string;
  lines: SketchLine[];
  recommended?: boolean;
}[] = [
  {
    value: "three",
    label: "Three versions per item",
    recommended: true,
    description:
      "Every agenda item is written three ways — (1) one sentence, (2) the main points, (3) the full discussion.",
    lines: [
      { indent: 0, width: 62, title: true, prefix: "A." },
      { indent: 0, width: 70, prefix: "1" },
      { indent: 0, width: 60, prefix: "2" },
      { indent: 1, width: 64 },
      { indent: 1, width: 52 },
      { indent: 0, width: 94, prefix: "3" },
      { indent: 1, width: 90 },
      { indent: 1, width: 86 },
      { indent: 1, width: 58 },
    ],
  },
  {
    value: "one",
    label: "One long version per item",
    description: "One paragraph for every agenda item, Brief or Detailed as chosen below.",
    lines: [
      { indent: 0, width: 62, title: true, prefix: "A." },
      { indent: 0, width: 92 },
      { indent: 0, width: 88 },
      { indent: 0, width: 94 },
      { indent: 0, width: 86 },
      { indent: 0, width: 90 },
      { indent: 0, width: 58 },
      { indent: 0, width: 62, title: true, prefix: "B." },
      { indent: 0, width: 90 },
      { indent: 0, width: 84 },
      { indent: 0, width: 52 },
    ],
  },
];


function derive(data: Record<string, string> | null) {
  const d = data ?? {};
  return {
    // Unset means enabled, matching isAiEnabled() / showGenerateNarrative defaults.
    showGenerateNarrative: d.showGenerateNarrative !== "false",
    // Unset reads as OFF, matching the registry default.
    minutesSegmentedEnabled: d.minutesSegmentedEnabled === "true",
    // Unset reads as Detailed — see src/lib/minutes-narrative-length.ts.
    minutesNarrativeLength: parseMinutesNarrativeLength(d[MINUTES_NARRATIVE_LENGTH_SETTING_KEY]),
    aiMinutesReviewEnabled: d.aiMinutesReviewEnabled === "true",
    // Unset reads as ON, matching the registry default — the grant is the
    // decision for a beta; this is the district's own off switch.
    minutesYoutubePlaybackEnabled: d.minutesYoutubePlaybackEnabled !== "false",
    // Read-only, for the note when AI is off — the master switch is on AI Tools.
    aiEnabled: d.aiEnabled !== "false",
  };
}

export default function AiMinutesCard({
  initialSettings,
  delay = 0.2,
  showAiOffNote = true,
  includeReview = true,
  only,
}: {
  /** The page's own server-rendered snapshot, when it has one. */
  initialSettings: Record<string, string> | null;
  delay?: number;
  /** False on AI Tools itself, where the master switch is on the same page. */
  showAiOffNote?: boolean;
  /**
   * When false, hide and do not save `aiMinutesReviewEnabled` (for a host that
   * owns that key elsewhere). Defaults to true — both Minutes Tools and AI Tools
   * show the review switch on this card.
   */
  includeReview?: boolean;
  /**
   * Show (and save) just one of the card's two tools — the minutes editor's
   * Customize Minutes modal gives each its own entry. Unset shows both.
   */
  only?: "maker" | "review";
}) {
  const showMaker = only !== "review";
  const showReview = includeReview && only !== "maker";
  const { plan } = useRole();
  const showYoutube = showMaker;
  const { openSettings } = useSettingsModal();
  const { value: v, commit, save, saving, status, error } = useOwnedSettings(initialSettings, derive);

  const body = (next: typeof v): Record<string, string> => ({
    ...(showMaker
      ? {
          showGenerateNarrative: String(next.showGenerateNarrative),
          minutesSegmentedEnabled: String(next.minutesSegmentedEnabled),
          [MINUTES_NARRATIVE_LENGTH_SETTING_KEY]: next.minutesNarrativeLength,
        }
      : {}),
    ...(showYoutube ? { minutesYoutubePlaybackEnabled: String(next.minutesYoutubePlaybackEnabled) } : {}),
    ...(showReview ? { aiMinutesReviewEnabled: String(next.aiMinutesReviewEnabled) } : {}),
  });

  // Shows the change at once, undoes it if the write fails.
  const update = (patch: Partial<typeof v>) => commit({ ...v, ...patch }, body);

  const makerRow: ToolRow = {
    label: "AI Minute Maker",
    description: "Create an AI generated version of meeting minutes from an audio source.",
    key: "showGenerateNarrative",
    value: v.showGenerateNarrative,
  };
  const reviewRow: ToolRow = {
    label: "AI Quality Minutes Review",
    description:
      "Have AI check human minutes for issues. Only works when AI Minutes have been generated for a meeting.",
    key: "aiMinutesReviewEnabled",
    value: v.aiMinutesReviewEnabled,
  };
  const youtubeRow: ToolRow = {
    label: "YouTube video playback",
    description:
      "Play the meeting's YouTube video in the minutes editor — from a recording link, or AI Minutes made from a YouTube link. Off, AI Minutes made from YouTube are read aloud by a synthetic voice instead.",
    key: "minutesYoutubePlaybackEnabled",
    value: v.minutesYoutubePlaybackEnabled,
  };
  const onToggle = (key: string, next: boolean) =>
    update(
      key === "showGenerateNarrative"
        ? { showGenerateNarrative: next }
        : key === "minutesYoutubePlaybackEnabled"
          ? { minutesYoutubePlaybackEnabled: next }
          : { aiMinutesReviewEnabled: next }
    );

  return (
    <FadeIn
      delay={delay}
      data-tour="settings-minutes-ai"
      className="rounded-xl p-6 mb-6"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
    >
      <div className="flex items-center justify-between mb-5">
        <h2
          className="font-semibold tracking-widest uppercase flex items-center gap-2"
          style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
        >
          AI Minutes
        </h2>
        <div className="flex items-center">
          <AutosaveCue status={status} />
          <TileSaveButton onSave={() => save(body(v))} />
        </div>
      </div>
      {error && (
        <p role="alert" className="mb-4" style={{ fontSize: "0.875rem", color: "var(--danger)" }}>
          {error}
        </p>
      )}
      {showAiOffNote && !v.aiEnabled && (
        <p className="mb-4" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
          Artificial intelligence features are off under{" "}
          <button
            type="button"
            className="underline font-medium"
            style={{ color: "var(--primary-700)" }}
            onClick={() => openSettings("ai-tools")}
          >
            AI Tools
          </button>
          . The switches below can be set now; they take effect once AI is on.
        </p>
      )}
      <div className="space-y-3">
        {showMaker && renderToolRow(makerRow, plan, onToggle, { busy: saving })}
        {showYoutube && renderToolRow(youtubeRow, plan, onToggle, { busy: saving })}
        {showMaker && v.showGenerateNarrative && (
          <div data-setting="minutesSegmentedEnabled" className="py-1">
            <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              AI Minute Maker Exports
            </div>
            <div role="radiogroup" aria-label="AI Minute Maker output" className="grid gap-4 sm:grid-cols-2">
              {AI_OUTPUT_OPTIONS.map((opt) => {
                const selected = (opt.value === "three") === v.minutesSegmentedEnabled;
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
                        name="minutesAiOutput"
                        value={opt.value}
                        checked={selected}
                        disabled={saving}
                        onChange={() => update({ minutesSegmentedEnabled: opt.value === "three" })}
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
            {!v.minutesSegmentedEnabled && (
              <div data-setting={MINUTES_NARRATIVE_LENGTH_SETTING_KEY} className="mt-4">
                <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Length
                </div>
                <div role="radiogroup" aria-label="AI Minute Maker length" className="space-y-2">
                  {MINUTES_NARRATIVE_LENGTH_OPTIONS.map((opt) => (
                    <label key={opt.value} className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="minutesNarrativeLength"
                        className="mt-1"
                        value={opt.value}
                        checked={v.minutesNarrativeLength === opt.value}
                        disabled={saving}
                        onChange={() => update({ minutesNarrativeLength: opt.value })}
                      />
                      <span>
                        <span className="font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                          {opt.label}
                        </span>
                        <span className="block" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                          {opt.description}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
                <p className="mt-2" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                  Only the narrative paragraph changes. Motions, votes, key points, attendance and public
                  comments are captured in full either way.
                </p>
              </div>
            )}
          </div>
        )}
        {showReview && (
          <div
            className={showMaker ? "pt-3" : undefined}
            style={showMaker ? { borderTop: "1px solid var(--border-light)" } : undefined}
          >
            {renderToolRow(reviewRow, plan, onToggle, { busy: saving })}
          </div>
        )}
      </div>
    </FadeIn>
  );
}
