"use client";

import { useRole } from "@/lib/role-context";
import { AutosaveCue, renderToolRow } from "./settings-shared";
import { useOwnedSettings } from "./use-owned-settings";

/**
 * AI Quality Minutes Review, as it appears under Reviews on AI Tools. The same
 * setting (`aiMinutesReviewEnabled`) also has a row in the AI Minutes tile on
 * Minutes Tools. On AI Tools this row owns the key and saves only it, and the AI
 * Minutes tile there is told to leave it out (`includeReview={false}`), so two
 * switches for one key never hold two copies on one page.
 */
export default function MinutesReviewRow({ initialSettings }: { initialSettings: Record<string, string> | null }) {
  const { plan } = useRole();
  const { value, commit, saving, status, error } = useOwnedSettings(initialSettings, (d) => ({
    aiMinutesReviewEnabled: (d ?? {}).aiMinutesReviewEnabled === "true",
  }));
  return (
    <>
      {renderToolRow(
        {
          label: "AI Quality Minutes Review",
          description:
            "In the minutes editor, check a draft against the AI Minutes for the same meeting. It flags where the draft and the AI record disagree about what happened — votes, motions, who moved or seconded, a missing board action — and proofreads the spelling and grammar separately. Needs an AI Minute Maker run for the meeting.",
          key: "aiMinutesReviewEnabled",
          value: value.aiMinutesReviewEnabled,
        },
        plan,
        (_key, next) =>
          commit({ aiMinutesReviewEnabled: next }, (n) => ({ aiMinutesReviewEnabled: String(n.aiMinutesReviewEnabled) })),
        { showProBadge: false, busy: saving },
      )}
      <AutosaveCue status={status} />
      {error && (
        <p role="alert" className="mt-2" style={{ fontSize: "0.875rem", color: "var(--danger)" }}>
          {error}
        </p>
      )}
    </>
  );
}
