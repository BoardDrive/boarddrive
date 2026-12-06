"use client";

import { useEffect, useState } from "react";
import type { Meeting } from "@/lib/types";
import { afterFirstPaint } from "@/lib/attachment-prefetch";

/**
 * Which sections the caller handed us already populated.
 *
 * `null` does NOT mean "no section is loaded": it means the payload arrived
 * complete and this hook has no fetch to make. The server-rendered viewer
 * passes null only for a meeting with no visible sections at all, and the demo
 * (`/demo/meetings/[id]`) passes it because the whole graph came out of the
 * browser store. Seeding an empty set for that case left the content pane's
 * `sectionPending` test true forever, so the demo drew "Loading section…" in
 * place of every section's items and never recovered.
 */
export function initialLoadedIds(
  sections: { id: string }[],
  initialLoadedSectionId: string | null,
): Set<string> {
  if (initialLoadedSectionId) return new Set([initialLoadedSectionId]);
  return new Set(sections.map((s) => s.id));
}

/**
 * The viewer page server-renders the table of contents plus the FIRST section
 * only; every other section arrives as a stub with an empty `items` array. This
 * hook fetches the real ones after first paint and merges them in.
 *
 * `sectionsHydrating` stays true for that window so the content pane can show a
 * loading line instead of an empty agenda, and so attachment prefetching knows
 * to wait until it has real attachment ids to prefetch.
 */
export function useSectionHydration({
  initialMeeting,
  initialLoadedSectionId,
  prefix,
}: {
  initialMeeting: Meeting;
  initialLoadedSectionId: string | null;
  prefix: string;
}) {
  const [meeting, setMeeting] = useState(initialMeeting);
  const [loadedSectionIds, setLoadedSectionIds] = useState<Set<string>>(() =>
    initialLoadedIds(initialMeeting.sections, initialLoadedSectionId),
  );
  const [sectionsHydrating, setSectionsHydrating] = useState(
    () => initialLoadedSectionId !== null && initialMeeting.sections.length > 1,
  );

  useEffect(() => {
    if (!initialLoadedSectionId || meeting.sections.length <= 1) {
      setSectionsHydrating(false);
      return;
    }
    let cancelled = false;
    afterFirstPaint(() => {
      fetch(`${prefix}/api/meetings/${meeting.id}/viewer-sections?exclude=${initialLoadedSectionId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => {
          if (cancelled || !json?.sections) return;
          const loaded = json.sections as Meeting["sections"];
          setMeeting((prev) => ({
            ...prev,
            sections: prev.sections.map((stub) => loaded.find((s) => s.id === stub.id) ?? stub),
          }));
          setLoadedSectionIds((prev) => {
            const next = new Set(prev);
            for (const s of loaded) next.add(s.id);
            return next;
          });
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setSectionsHydrating(false);
        });
    });
    return () => {
      cancelled = true;
    };
    // Runs once on mount — the stub payload it replaces never changes afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { meeting, loadedSectionIds, sectionsHydrating };
}
