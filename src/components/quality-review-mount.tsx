"use client";

import { useEffect, useState, type ComponentType } from "react";
import { useAiReviewContext } from "@/lib/ai-review-context";
import {
  getQualityReviewPanelSync,
  loadQualityReviewPanel,
} from "./quality-review-loader";

/**
 * Holds the quality-review slide-out out of the app-wide bundle until a review
 * is opened, a generation is in flight, or the chunk has been warmed for a
 * swap from the agenda drawer.
 *
 * Once warmed, `getQualityReviewPanelSync` is populated before `primePanel`
 * flips, so this paints the idle panel on that commit — not on a later effect.
 * That keeps Agenda → AI Review from undocking into an empty left edge.
 */
export default function QualityReviewMount() {
  const { panel, tasks, panelPrimed } = useAiReviewContext();
  const [Panel, setPanel] = useState<ComponentType | null>(getQualityReviewPanelSync);

  const shouldLoad = panel != null || tasks.length > 0 || panelPrimed;
  const Resolved = Panel ?? getQualityReviewPanelSync();

  useEffect(() => {
    if (!shouldLoad) return;
    const sync = getQualityReviewPanelSync();
    if (sync) {
      setPanel(() => sync);
      return;
    }
    let cancelled = false;
    void loadQualityReviewPanel().then((mod) => {
      if (!cancelled) setPanel(() => mod.default);
    });
    return () => {
      cancelled = true;
    };
  }, [shouldLoad]);

  if (!shouldLoad || !Resolved) return null;
  // `Resolved` is not a component built during render, which is what this rule
  // guards against: both sources hand back the SAME object every time — the
  // loader caches the module's default export in a module-level singleton
  // (`cachedDefault`), and the state holds that identical reference. The
  // identity is therefore stable across renders and the panel never remounts;
  // the rule simply cannot see through the `??`.
  // eslint-disable-next-line react-hooks/static-components
  return <Resolved />;
}
