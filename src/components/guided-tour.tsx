"use client";

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { useRole } from "@/lib/role-context";

// Some targets render two responsive variants at once (e.g. a mobile pill row
// and a desktop button both tagged the same data-tour value, toggled with
// Tailwind's `hidden`/`lg:hidden`). querySelector always returns the first
// match in DOM order, which can be the currently-hidden one — hidden elements
// report a zero-size rect, which pins the tooltip off-screen in a corner. Walk
// every match and prefer the one that actually has layout size.
function findTourTarget(target: string): Element | null {
  const matches = document.querySelectorAll(`[data-tour="${target}"]`);
  for (const el of matches) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return el;
  }
  return matches[0] ?? null;
}

export interface TourStep {
  target: string; // data-tour attribute value, or "_welcome" for centered intro
  title: string;
  description: string;
  placement?: "top" | "bottom" | "left" | "right";
  requiresRole?: string[];
  alwaysShow?: boolean;       // keep the step even when its target is not on the page yet (an earlier step brings it in)
  onEnter?: () => void;       // called when this step becomes active
  onEnterDelay?: number;      // ms to wait before calling onEnter (default 50)
  onExit?: () => void;        // called when leaving this step
  simulateClick?: string;     // CSS selector — animate a fake cursor to this element, then click it
  simulateClickDelay?: number; // ms to wait before starting cursor animation (default 600)
  simulateClicks?: Array<{ selector: string; delay?: number }>; // multiple sequential cursor clicks; `delay` is ms to hold between clicks (default 800)
}

interface GuidedTourProps {
  tourId: string;         // unique tour identifier
  steps: TourStep[];
  eventName?: string;     // custom event to manually trigger tour (e.g., "start-tour")
  autoStart?: boolean;    // auto-show on first visit (default true)
  forceStart?: boolean;   // bypass completion check and start immediately (e.g. cross-page continuation)
  sidebarOffset?: boolean; // account for sidebar when centering welcome (default true)
  /** Called with the active step's target on every step change, and with null when the tour ends. */
  onStepChange?: (target: string | null) => void;
}

/**
 * A finished tour never un-finishes, so "completed" is remembered in this
 * browser and the database is only asked when it isn't. Keyed by user so a
 * shared computer doesn't hide one person's tours from the next. Every access
 * is guarded: storage can be missing or throw (private windows, blocked site
 * data), and then the check just falls through to the database.
 */
const tourDoneKey = (userId: string, tourId: string) => `bd-tour-done:${userId}:${tourId}`;

function readTourDone(userId: string, tourId: string): boolean {
  try {
    return window.localStorage.getItem(tourDoneKey(userId, tourId)) === "1";
  } catch {
    return false;
  }
}

function writeTourDone(userId: string, tourId: string) {
  try {
    window.localStorage.setItem(tourDoneKey(userId, tourId), "1");
  } catch {
    // Nothing to do: the database still has the answer.
  }
}

export default function GuidedTour({
  tourId,
  steps,
  eventName,
  autoStart = true,
  forceStart = false,
  sidebarOffset = true,
  onStepChange,
}: GuidedTourProps) {
  const onStepChangeRef = useRef(onStepChange);
  onStepChangeRef.current = onStepChange;
  const { role, user, tenantSlug } = useRole();
  // The no-login demo keeps its own tour record and replays on "Start over";
  // a permanent browser flag would defeat that.
  const rememberLocally = tenantSlug !== "demo";
  const [active, setActive] = useState(false);
  const [step, setStep] = useState(0);
  const [targetRect, setTargetRect] = useState<DOMRect | null>(null);
  const [visibleSteps, setVisibleSteps] = useState<TourStep[]>([]);
  const [completionChecked, setCompletionChecked] = useState(false);
  const [isCompleted, setIsCompleted] = useState(false);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; phase: "idle" | "moving" | "clicking" | "done" } | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [measuredTooltipH, setMeasuredTooltipH] = useState(280);
  const cursorTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  // Rendered unconditionally (even while dormant), at this tour's real spot in
  // the tree, so its aria-hidden ancestry reflects whether a modal currently
  // sits on top of the page this tour belongs to (Radix marks the background
  // aria-hidden while a Dialog is open — see dialog.tsx). That's the check
  // that stops a page a modal is covering from also starting its own tour
  // when a "start-tour" event reaches every mounted instance at once.
  const sentinelRef = useRef<HTMLSpanElement>(null);

  // Build the visible steps list when tour starts. A target that is in the
  // DOM but not rendered (`display: none` on it or an ancestor — a desktop-only
  // button on a phone, a hidden trigger) has no client rects; keeping that step
  // pinned the tooltip to an empty box in a corner. Collapsed-but-rendered
  // targets (a 0-height section body an earlier step expands) still have rects
  // and are kept.
  const buildVisibleSteps = useCallback(() => {
    return steps.filter((s) => {
      if (s.requiresRole && !s.requiresRole.includes(role)) return false;
      if (s.target === "_welcome" || s.alwaysShow) return true;
      const matches = document.querySelectorAll(`[data-tour="${s.target}"]`);
      for (const el of matches) {
        if (el.getClientRects().length > 0) return true;
      }
      return false;
    });
  }, [role, steps]);

  const currentStep = visibleSteps[step];
  const isWelcome = currentStep?.target === "_welcome";
  const totalSteps = visibleSteps.length;

  // Define callbacks first so effects can reference them
  const completeTour = useCallback(() => {
    setActive(false);
    setStep(0);
    setTargetRect(null);
    setIsCompleted(true);
    if (rememberLocally && user?.id) writeTourDone(user.id, tourId);
    // Save to database
    fetch("/api/tours", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tourId }),
    }).catch(() => {});
  }, [tourId, user?.id, rememberLocally]);

  const next = useCallback(() => {
    setStep((s) => {
      if (s < totalSteps - 1) return s + 1;
      completeTour();
      return s;
    });
  }, [totalSteps, completeTour]);

  const prev = useCallback(() => {
    setStep((s) => (s > 0 ? s - 1 : s));
  }, []);

  // Check completion status from database on mount
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    // Finished in this browser before: no need to ask the database.
    if (rememberLocally && readTourDone(userId, tourId)) {
      setIsCompleted(true);
      setCompletionChecked(true);
      return;
    }
    fetch(`/api/tours?tourId=${encodeURIComponent(tourId)}`)
      .then((r) => r.json())
      .then((data) => {
        setIsCompleted(data.completed);
        setCompletionChecked(true);
        // Remember a "yes" so the next page load skips this request. A "no" is
        // never stored: it can change, and a stale one would replay the tour.
        if (data.completed && rememberLocally) writeTourDone(userId, tourId);
      })
      .catch(() => setCompletionChecked(true));
  }, [userId, tourId, rememberLocally]);

  const forceStartFiredRef = useRef(false);

  /**
   * Build the step list, retrying while its targets are still mounting, and
   * hand the first non-empty result to `onReady`. Returns a cancel function.
   *
   * minutes-review (and similar) attach their `data-tour` nodes only after
   * an async load, so a single snapshot often finds nothing — which used to
   * leave `active` true with zero steps, or start the tour before its CTA
   * existed. All three entry points (autoStart, forceStart, manual trigger)
   * share this so one of them cannot quietly go without the retry: the manual
   * path did, and answered a "Show me →" click on a still-loading page by
   * doing nothing at all.
   *
   * The pending timer is tracked here rather than in `cursorTimersRef`, which
   * `clearAllTimers` empties when a tour exits — an unrelated teardown would
   * otherwise cancel a retry mid-flight.
   */
  const startWhenTargetsMount = useCallback(
    (
      onReady: (steps: TourStep[]) => void,
      { delay, maxAttempts }: { delay: number; maxAttempts: number }
    ) => {
      let cancelled = false;
      let attempts = 0;
      let timer: ReturnType<typeof setTimeout>;
      const tryStart = () => {
        if (cancelled) return;
        // A page sitting behind an open modal is exactly as unusable as a
        // target that hasn't mounted yet — treat it the same way and retry,
        // rather than starting a tour the user can't see or reach.
        const obscured = !!sentinelRef.current?.closest('[aria-hidden="true"]');
        const next = obscured ? [] : buildVisibleSteps();
        if (next.length > 0) {
          onReady(next);
          return;
        }
        if (attempts++ < maxAttempts) timer = setTimeout(tryStart, 200);
      };
      timer = setTimeout(tryStart, delay);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    },
    [buildVisibleSteps]
  );

  // Auto-show on first visit, or forceStart (cross-page continuation).
  useEffect(() => {
    if (!userId || !completionChecked) return;
    const show = (next: TourStep[]) => {
      setVisibleSteps(next);
      setActive(true);
    };
    if (forceStart && !forceStartFiredRef.current) {
      forceStartFiredRef.current = true;
      return startWhenTargetsMount(show, { delay: 300, maxAttempts: 20 });
    }
    if (!autoStart || isCompleted) return;
    return startWhenTargetsMount(show, { delay: 800, maxAttempts: 25 });
  }, [userId, autoStart, forceStart, completionChecked, isCompleted, startWhenTargetsMount]);

  // Listen for manual trigger event.
  //
  // `detail.startAtTarget` opens the tour on the step whose `target` matches,
  // rather than at step 0. That's what lets a help topic say "Show me →" and
  // land on the control it describes. An unknown or role-filtered-out target
  // falls back to step 0 so the tour always runs rather than opening blank.
  useEffect(() => {
    if (!eventName) return;
    // A click is an explicit request, so this one starts without an opening
    // delay — the retry only costs anything when the targets are not up yet.
    let cancelRetry: (() => void) | null = null;
    const handler = (event: Event) => {
      const startAtTarget = (event as CustomEvent<{ startAtTarget?: string }>).detail
        ?.startAtTarget;
      cancelRetry?.();
      cancelRetry = startWhenTargetsMount(
        (next) => {
          const index = startAtTarget
            ? next.findIndex((s) => s.target === startAtTarget)
            : -1;
          setStep(index >= 0 ? index : 0);
          setTargetRect(null);
          prevStepRef.current = -1;
          setVisibleSteps(next);
          setActive(true);
        },
        { delay: 0, maxAttempts: 25 }
      );
    };
    window.addEventListener(eventName, handler);
    return () => {
      window.removeEventListener(eventName, handler);
      cancelRetry?.();
    };
  }, [eventName, startWhenTargetsMount]);

  const prevStepRef = useRef<number>(-1);
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Position the spotlight on the current target element
  const updateTargetRect = useCallback(() => {
    if (!currentStep || isWelcome) {
      setTargetRect(null);
      return;
    }
    const el = findTourTarget(currentStep.target);
    if (el) {
      setTargetRect(el.getBoundingClientRect());
    } else {
      setTargetRect(null);
    }
  }, [currentStep, isWelcome]);

  useEffect(() => {
    if (!active) return;
    // Only scroll when the target is mostly off-screen. `block: "center"` on a
    // tall card (meeting tile, whole section) yanked the page down to the
    // first agenda items and hid the tooltip under the overlay.
    if (currentStep && !isWelcome) {
      const el = findTourTarget(currentStep.target);
      if (el) {
        const rect = el.getBoundingClientRect();
        const margin = 48;
        const mostlyOffscreen =
          rect.bottom < margin ||
          rect.top > window.innerHeight - margin ||
          rect.right < margin ||
          rect.left > window.innerWidth - margin;
        if (mostlyOffscreen) {
          el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
          const t = setTimeout(updateTargetRect, 400);
          cursorTimersRef.current.push(t);
        }
      }
    }
    updateTargetRect();
    window.addEventListener("resize", updateTargetRect);
    window.addEventListener("scroll", updateTargetRect, true);
    return () => {
      window.removeEventListener("resize", updateTargetRect);
      window.removeEventListener("scroll", updateTargetRect, true);
    };
  }, [active, step, updateTargetRect, currentStep, isWelcome]);

  useLayoutEffect(() => {
    if (!active || !tooltipRef.current) return;
    setMeasuredTooltipH(tooltipRef.current.offsetHeight || 280);
  }, [active, step, currentStep?.title, currentStep?.description]);

  const scheduleRemeasures = useCallback(() => {
    // Re-measure 10 times over ~3s to catch post-animation layout shifts
    const delays = [50, 150, 300, 500, 700, 1000, 1300, 1700, 2200, 2800];
    for (const d of delays) {
      const t = setTimeout(updateTargetRect, d);
      cursorTimersRef.current.push(t);
    }
  }, [updateTargetRect]);

  const clearAllTimers = useCallback(() => {
    for (const t of cursorTimersRef.current) clearTimeout(t);
    cursorTimersRef.current = [];
    if (enterTimerRef.current) clearTimeout(enterTimerRef.current);
  }, []);

  // Fire onEnter/onExit/simulateClick callbacks when step changes
  useEffect(() => {
    if (!active) return;
    const prevStep = prevStepRef.current;
    if (prevStep !== step) {
      clearAllTimers();
      setCursorPos(null);

      if (prevStep >= 0 && prevStep < visibleSteps.length) {
        // Defer: onExit often clicks DOM that updates React state (e.g. menus).
        // Running that sync inside this effect triggers flushSync warnings.
        const onExit = visibleSteps[prevStep].onExit;
        if (onExit) queueMicrotask(onExit);
      }

      const currentStepData = visibleSteps[step];
      if (!currentStepData) { prevStepRef.current = step; return; }
      onStepChangeRef.current?.(currentStepData.target);

      // If step has cursor clicks, animate cursor then click.
      // onEnter still fires immediately (before the animation) so steps can
      // set sessionStorage / other side-effects before the navigation happens.
      const clickSequence: Array<{ selector: string; delay?: number }> | null =
        currentStepData.simulateClicks && currentStepData.simulateClicks.length > 0
          ? currentStepData.simulateClicks
          : currentStepData.simulateClick
            ? [{ selector: currentStepData.simulateClick }]
            : null;

      if (currentStepData.onEnter && clickSequence) {
        const preDelay = currentStepData.onEnterDelay ?? 50;
        enterTimerRef.current = setTimeout(() => currentStepData.onEnter?.(), preDelay);
      }

      if (clickSequence) {
        const initialDelay = currentStepData.simulateClickDelay ?? 600;

        // Start cursor near center of spotlight
        const targetEl = findTourTarget(currentStepData.target);
        const startRect = targetEl?.getBoundingClientRect();
        if (startRect) {
          setCursorPos({
            x: startRect.left + startRect.width / 2,
            y: startRect.top + startRect.height / 2,
            phase: "idle",
          });
        }

        let elapsed = initialDelay;
        clickSequence.forEach((click, idx) => {
          const isLast = idx === clickSequence.length - 1;

          // Move cursor to click target
          const tMove = setTimeout(() => {
            const clickEl = document.querySelector(click.selector) as HTMLElement | null;
            if (!clickEl) return;
            const clickRect = clickEl.getBoundingClientRect();
            setCursorPos({
              x: clickRect.left + clickRect.width / 2,
              y: clickRect.top + clickRect.height / 2,
              phase: "moving",
            });
          }, elapsed);
          cursorTimersRef.current.push(tMove);

          // After cursor arrives, show click ripple
          const tRipple = setTimeout(() => {
            setCursorPos((prev) => prev ? { ...prev, phase: "clicking" } : null);
          }, elapsed + 500);
          cursorTimersRef.current.push(tRipple);

          // Perform actual click
          const tClick = setTimeout(() => {
            const clickEl = document.querySelector(click.selector) as HTMLElement | null;
            clickEl?.click();
            scheduleRemeasures();
            if (isLast) {
              setCursorPos((prev) => prev ? { ...prev, phase: "done" } : null);
              const tFade = setTimeout(() => setCursorPos(null), 400);
              cursorTimersRef.current.push(tFade);
            } else {
              // Reset to idle so the next "moving" transition animates from here
              setCursorPos((prev) => prev ? { ...prev, phase: "idle" } : null);
            }
          }, elapsed + 800);
          cursorTimersRef.current.push(tClick);

          // Advance time: 800ms for this click + hold gap before next
          elapsed += 800;
          if (!isLast) {
            elapsed += clickSequence[idx + 1].delay ?? 800;
          }
        });
      } else {
        // Normal onEnter flow
        const delay = currentStepData.onEnterDelay ?? 50;
        enterTimerRef.current = setTimeout(() => {
          currentStepData.onEnter?.();
          scheduleRemeasures();
        }, delay);
      }

      prevStepRef.current = step;
    }
  }, [active, step, visibleSteps, clearAllTimers, scheduleRemeasures]);

  // Clean up onExit when tour ends
  useEffect(() => {
    if (!active && prevStepRef.current >= 0 && prevStepRef.current < visibleSteps.length) {
      // Defer: onExit often clicks DOM that updates React state (e.g. menus).
      // Running that sync inside this effect triggers flushSync warnings.
      const onExit = visibleSteps[prevStepRef.current].onExit;
      if (onExit) queueMicrotask(onExit);
      prevStepRef.current = -1;
      setCursorPos(null);
      onStepChangeRef.current?.(null);
    }
    return clearAllTimers;
  }, [active, visibleSteps, clearAllTimers]);

  // Keyboard navigation
  const stepRef = useRef(step);
  const totalStepsRef = useRef(totalSteps);
  stepRef.current = step;
  totalStepsRef.current = totalSteps;

  useEffect(() => {
    if (!active) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") completeTour();
      if (e.key === "ArrowRight" || e.key === "Enter") {
        if (stepRef.current < totalStepsRef.current - 1) {
          setStep((s) => s + 1);
        } else {
          completeTour();
        }
      }
      if (e.key === "ArrowLeft") {
        if (stepRef.current > 0) setStep((s) => s - 1);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [active, completeTour]);

  // Always rendered, even while dormant — see sentinelRef above.
  const sentinel = <span ref={sentinelRef} style={{ display: "none" }} />;

  if (!active || !currentStep) return sentinel;

  // Calculate tooltip position with viewport clamping
  const gap = 12;
  const viewportMargin = 16;
  // Measured when the ref is mounted; tall copy + nav buttons exceed 200px.
  const tooltipH = measuredTooltipH;

  const clampTooltipTop = (preferredTop: number, height: number) =>
    Math.max(
      viewportMargin,
      Math.min(preferredTop, window.innerHeight - viewportMargin - height),
    );

  const getTooltipStyle = (): React.CSSProperties => {
    if (isWelcome || !targetRect) {
      // Center horizontally in content area, positioned in upper third
      const sw = sidebarOffset && window.innerWidth >= 768 ? 240 : 0;
      const contentLeft = sw;
      const contentWidth = window.innerWidth - sw;
      const tooltipW = Math.min(420, window.innerWidth - 32);
      return {
        position: "fixed",
        top: "30%",
        left: contentLeft + (contentWidth - tooltipW) / 2,
        width: tooltipW,
        transform: "translateY(-50%)",
      };
    }

    const placement = currentStep.placement || "bottom";
    const style: React.CSSProperties = { position: "fixed" };

    const tooltipW = Math.min(340, window.innerWidth - viewportMargin * 2);
    const clampTooltipLeft = (idealLeft: number) =>
      Math.max(viewportMargin, Math.min(idealLeft, window.innerWidth - tooltipW - viewportMargin));

    switch (placement) {
      case "bottom": {
        const belowTop = targetRect.bottom + gap;
        let top: number;
        if (belowTop + tooltipH > window.innerHeight - viewportMargin) {
          const aboveTop = targetRect.top - gap - tooltipH;
          if (aboveTop >= viewportMargin) {
            top = aboveTop;
          } else {
            top = clampTooltipTop(
              targetRect.top + targetRect.height / 2 - tooltipH / 2,
              tooltipH,
            );
          }
        } else {
          top = belowTop;
        }
        style.top = top;
        style.left = clampTooltipLeft(targetRect.left + targetRect.width / 2 - tooltipW / 2);
        break;
      }
      case "top": {
        const aboveTop = targetRect.top - gap - tooltipH;
        let top: number;
        if (aboveTop < viewportMargin) {
          const belowTop = targetRect.bottom + gap;
          if (belowTop + tooltipH <= window.innerHeight - viewportMargin) {
            top = belowTop;
          } else {
            top = clampTooltipTop(
              targetRect.top + targetRect.height / 2 - tooltipH / 2,
              tooltipH,
            );
          }
        } else {
          top = clampTooltipTop(aboveTop, tooltipH);
        }
        style.top = top;
        style.left = clampTooltipLeft(targetRect.left + targetRect.width / 2 - tooltipW / 2);
        break;
      }
      case "right": {
        const preferredTop = targetRect.top + targetRect.height / 2 - tooltipH / 2;
        style.top = clampTooltipTop(preferredTop, tooltipH);
        const left = targetRect.right + gap;
        if (left + tooltipW > window.innerWidth - viewportMargin) {
          style.left = Math.max(viewportMargin, targetRect.left - tooltipW - gap);
        } else {
          style.left = left;
        }
        break;
      }
      case "left": {
        const preferredTop = targetRect.top + targetRect.height / 2 - tooltipH / 2;
        style.top = clampTooltipTop(preferredTop, tooltipH);
        style.right = window.innerWidth - targetRect.left + gap;
        break;
      }
    }

    return style;
  };

  // SVG overlay with cutout for the target element
  const spotlightPadding = 8;
  const borderRadius = 12;

  // Portaled to <body> rather than rendered in place: a tour step can fire
  // while mounted inside the settings modal, whose DialogContent is
  // translated (a CSS transform) and overflow-hidden. A transformed ancestor
  // becomes the containing block for `position: fixed` descendants, so
  // without the portal every fixed piece below — overlay, spotlight,
  // tooltip, cursor — would be clipped to the modal's box instead of the
  // real viewport. This stays a React descendant of whatever rendered
  // <GuidedTour> (a portal only moves the DOM node, not React's tree), which
  // is what lets Radix's Dialog treat a click in here as "inside" rather
  // than dismissing the modal.
  return (
    <>
      {sentinel}
      {createPortal(
        <AnimatePresence>
        {/* Outer shell is pointer-events:none so the spotlight hole lets clicks
            through to the real control. Only the dimmed panes and tooltip take
            events — otherwise the hole looked interactive but was dead, and a
            full-screen blocker sat above Skip / Got It in some stacking cases. */}
        <div className="fixed inset-0 z-[9999] pointer-events-none" aria-live="polite">
          {/* Dark overlay with spotlight cutout */}
          <motion.svg
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
            className="fixed inset-0 w-full h-full"
            style={{ pointerEvents: "none" }}
          >
            <defs>
              <mask id={`tour-spotlight-${tourId}`}>
                <rect width="100%" height="100%" fill="white" />
                {targetRect && (
                  <rect
                    x={targetRect.left - spotlightPadding}
                    y={targetRect.top - spotlightPadding}
                    width={targetRect.width + spotlightPadding * 2}
                    height={targetRect.height + spotlightPadding * 2}
                    rx={borderRadius}
                    fill="black"
                    style={{ transition: "x 0.35s ease, y 0.35s ease, width 0.35s ease, height 0.35s ease" }}
                  />
                )}
              </mask>
            </defs>
            <rect
              width="100%"
              height="100%"
              fill="rgba(0,0,0,0.6)"
              mask={`url(#tour-spotlight-${tourId})`}
            />
          </motion.svg>
  
          {/* Highlight ring around target */}
          {targetRect && (
            <div
              className="fixed pointer-events-none"
              style={{
                left: targetRect.left - spotlightPadding,
                top: targetRect.top - spotlightPadding,
                width: targetRect.width + spotlightPadding * 2,
                height: targetRect.height + spotlightPadding * 2,
                borderRadius,
                border: "2px solid rgba(255,185,42,0.7)",
                boxShadow: "0 0 0 4px rgba(255,185,42,0.15), 0 0 20px rgba(255,185,42,0.2)",
                transition: "left 0.35s ease, top 0.35s ease, width 0.35s ease, height 0.35s ease",
              }}
            />
          )}
  
          {/* Simulated cursor */}
          {cursorPos && cursorPos.phase !== "done" && (
            <div
              className="fixed pointer-events-none z-[10001]"
              style={{
                left: cursorPos.x,
                top: cursorPos.y,
                transform: "translate(-50%, -50%)",
                transition: cursorPos.phase === "moving" ? "left 0.5s ease-in-out, top 0.5s ease-in-out" : "none",
              }}
            >
              {/* Cursor dot */}
              <div
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: "50%",
                  background: "rgba(255,185,42,0.9)",
                  border: "2px solid white",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
                  transform: `translate(-50%, -50%) scale(${cursorPos.phase === "clicking" ? 0.7 : 1})`,
                  transition: "transform 0.15s ease-in-out",
                }}
              />
              {/* Click ripple */}
              {cursorPos.phase === "clicking" && (
                <div
                  style={{
                    position: "absolute",
                    left: -20,
                    top: -20,
                    width: 40,
                    height: 40,
                    borderRadius: "50%",
                    border: "2px solid rgba(255,185,42,0.6)",
                    animation: "tour-ripple 0.6s ease-out forwards",
                  }}
                />
              )}
            </div>
          )}
          <style>{`
            @keyframes tour-ripple {
              0% { transform: scale(0.5); opacity: 1; }
              100% { transform: scale(2.5); opacity: 0; }
            }
          `}</style>
  
          {/* Dimmed-area dismiss panes — leave the spotlight hole open so the
              highlighted control stays usable. Welcome / missing target: one pane. */}
          {targetRect ? (
            <>
              {/* top */}
              <div
                className="fixed left-0 right-0 top-0 pointer-events-auto"
                style={{ height: Math.max(0, targetRect.top - spotlightPadding), cursor: "default" }}
                onClick={completeTour}
              />
              {/* bottom */}
              <div
                className="fixed left-0 right-0 bottom-0 pointer-events-auto"
                style={{
                  top: targetRect.bottom + spotlightPadding,
                  cursor: "default",
                }}
                onClick={completeTour}
              />
              {/* left */}
              <div
                className="fixed left-0 pointer-events-auto"
                style={{
                  top: targetRect.top - spotlightPadding,
                  width: Math.max(0, targetRect.left - spotlightPadding),
                  height: targetRect.height + spotlightPadding * 2,
                  cursor: "default",
                }}
                onClick={completeTour}
              />
              {/* right */}
              <div
                className="fixed pointer-events-auto"
                style={{
                  top: targetRect.top - spotlightPadding,
                  left: targetRect.right + spotlightPadding,
                  right: 0,
                  height: targetRect.height + spotlightPadding * 2,
                  cursor: "default",
                }}
                onClick={completeTour}
              />
            </>
          ) : (
            <div
              className="fixed inset-0 pointer-events-auto"
              onClick={completeTour}
              style={{ cursor: "default" }}
            />
          )}
  
          {/* Tooltip */}
          <motion.div
            ref={tooltipRef}
            key={step}
            initial={{ opacity: 0, scale: 0.9, y: 12 }}
            animate={{
              opacity: 1,
              scale: isWelcome
                ? [0.9, 1.04, 0.97, 1.03, 0.98, 1.02, 0.99, 1]
                : [0.9, 1.03, 0.98, 1],
              y: 0,
            }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{
              duration: 0.45,
              scale: isWelcome
                ? { times: [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1], duration: 1.2 }
                : { times: [0, 0.5, 0.75, 1], duration: 0.5 },
              ease: "easeOut",
            }}
            className="pointer-events-auto"
            style={{
              ...getTooltipStyle(),
              zIndex: 10000,
              maxWidth: isWelcome ? undefined : 340,
              ...(isWelcome ? {} : { width: "calc(100vw - 32px)" }),
              transition: "top 0.35s ease, bottom 0.35s ease, left 0.35s ease, right 0.35s ease",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="rounded-xl overflow-hidden"
              style={{
                background: "var(--card, #fff)",
                boxShadow: "0 20px 60px rgba(0,0,0,0.3), 0 0 0 1px rgba(255,185,42,0.2)",
              }}
            >
              {/* Gold top accent */}
              <div
                style={{
                  height: 3,
                  background: "linear-gradient(90deg, #FFB92A, #f59e0b)",
                }}
              />
  
              <div className="px-5 py-4">
                {/* Step counter */}
                <div className="flex items-center justify-between mb-2">
                  <span
                    className="font-medium uppercase tracking-widest"
                    style={{
                      fontSize: "0.6875rem",
                      color: "#d97706",
                    }}
                  >
                    {isWelcome ? "Getting Started" : `Step ${step + 1} of ${totalSteps}`}
                  </span>
                  <button
                    onClick={completeTour}
                    className="p-1 rounded-md transition-colors hover:bg-black/5"
                    aria-label="Close tour"
                    style={{ color: "var(--text-muted, #94a3b8)" }}
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
  
                <h3
                  className="font-semibold tracking-tight"
                  style={{
                    fontFamily: "var(--font-display)",
                    color: "var(--primary-900, #0f172a)",
                    fontSize: "1.125rem",
                  }}
                >
                  {currentStep.title}
                </h3>
                <p
                  className="mt-1.5 leading-relaxed"
                  style={{
                    color: "var(--text-muted, #64748b)",
                    fontSize: "0.9375rem",
                  }}
                >
                  {currentStep.description}
                </p>
  
                {/* Progress dots + navigation */}
                <div className="mt-4 flex items-center justify-between">
                  <div className="flex gap-1.5">
                    {visibleSteps.map((_, i) => (
                      <div
                        key={i}
                        className="rounded-full transition-all duration-300"
                        style={{
                          width: i === step ? 20 : 6,
                          height: 6,
                          background:
                            i === step
                              ? "#FFB92A"
                              : i < step
                                ? "rgba(255,185,42,0.4)"
                                : "var(--border, #e2e8f0)",
                        }}
                      />
                    ))}
                  </div>
  
                  <div className="flex items-center gap-2">
                    {step === 0 ? (
                      <button
                        onClick={completeTour}
                        className="px-3 py-1.5 rounded-lg font-medium transition-colors"
                        style={{
                          color: "var(--text-muted, #94a3b8)",
                          fontSize: "0.875rem",
                        }}
                      >
                        Skip Tour
                      </button>
                    ) : (
                      <button
                        onClick={prev}
                        className="px-3 py-1.5 rounded-lg font-medium transition-colors hover:bg-black/5"
                        style={{
                          color: "var(--text-muted, #94a3b8)",
                          fontSize: "0.875rem",
                        }}
                      >
                        Back
                      </button>
                    )}
                    <button
                      onClick={next}
                      className="px-4 py-1.5 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md"
                      style={{
                        background: "#1F3263",
                        fontSize: "0.875rem",
                      }}
                    >
                      {step === totalSteps - 1
                        ? "Got It"
                        : isWelcome
                          ? "Start Tour"
                          : "Next"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        </div>
        </AnimatePresence>,
        document.body
      )}
    </>
  );
}
