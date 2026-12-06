"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useMotionValue, useTransform, animate } from "framer-motion";
import { HELP_PANEL_WIDTH } from "@/lib/help-context";

const DISPLAY_MS = 5000;
/** How long the ring holds on an intermediate click (e.g. Tools) before opening it. */
const STEP_RING_MS = 1100;
const MENU_OPEN_MS = 160;
const SPOTLIGHT_PADDING = 8;
const BORDER_RADIUS = 12;
const SWIRL_MS = 820;
const AMBER = "255,185,42";
const TRAIL_POINTS = 18;

const SETTLE_TICK_MS = 50;
const SETTLE_NEED_MS = 150;
const SETTLE_MIN_MS = 80;
const SETTLE_MAX_MS = 2000;

type Point = { x: number; y: number };

type SpotlightDetail = {
  target?: string;
  origin?: Point;
  openTrigger?: string;
};

type FlightStep = {
  /** data-tour value to ring. */
  target: string;
  /** After ringing, click this open so the next step's target can mount. */
  openAfter?: boolean;
};

type Cubic = { p0: Point; p1: Point; p2: Point; p3: Point };

/**
 * A target can be drawn twice — a mobile and a desktop variant under one
 * data-tour value, one of them `hidden` — and the first in DOM order may be
 * the hidden one, which measures 0×0 and pins the ring to a corner. Prefer the
 * copy with layout size (the same rule guided-tour.tsx's findTourTarget uses).
 */
function findTarget(target: string): Element | null {
  const matches = document.querySelectorAll(`[data-tour="${target}"]`);
  for (const el of matches) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return matches[0] ?? null;
}

function cubicPoint(c: Cubic, t: number): Point {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  return {
    x: uu * u * c.p0.x + 3 * uu * t * c.p1.x + 3 * u * tt * c.p2.x + tt * t * c.p3.x,
    y: uu * u * c.p0.y + 3 * uu * t * c.p1.y + 3 * u * tt * c.p2.y + tt * t * c.p3.y,
  };
}

function buildSwirlCubic(from: Point, to: Point): Cubic {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const curl = Math.min(160, Math.max(48, dist * 0.32));
  const nx = -dy / dist;
  const ny = dx / dist;
  return {
    p0: from,
    p1: {
      x: from.x + dx * 0.22 + nx * curl * 0.25,
      y: from.y + dy * 0.05 - Math.sign(dy || -1) * curl * 0.7,
    },
    p2: {
      x: to.x - dx * 0.05 + nx * curl * 1.05,
      y: to.y - dy * 0.2 + ny * curl * 0.55,
    },
    p3: to,
  };
}

/**
 * Rings a `data-tour` target on "help-spotlight" (see spotlightTarget).
 * When `openTrigger` differs from `target`, runs a two-beat sequence: comet +
 * ring on the trigger, open it, then comet + ring on the nested target. When
 * `openTrigger` equals `target`, rings that control once and clicks it open
 * (no second hop) — for collapsed panels where the click is the whole answer.
 * Dismisses after DISPLAY_MS on the final ring, or on click / Escape.
 */
export default function HelpSpotlight() {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [origin, setOrigin] = useState<Point | null>(null);
  const [dest, setDest] = useState<Point | null>(null);
  const [phase, setPhase] = useState<"swirl" | "ring" | null>(null);
  const [isFinalStep, setIsFinalStep] = useState(true);
  // Remount key so each leg of a multi-step flight gets a fresh SwirlFlight.
  const [flightKey, setFlightKey] = useState(0);

  const targetRef = useRef<string | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const flightIdRef = useRef(0);
  // data-tour of a menu we opened — closed again on dismiss if still expanded.
  const openedTriggerRef = useRef<string | null>(null);
  const originRef = useRef<Point | null>(null);

  const clearTimers = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
    for (const t of pendingTimersRef.current) clearTimeout(t);
    pendingTimersRef.current = [];
  }, []);

  const closeOpenedTrigger = useCallback(() => {
    const openTrigger = openedTriggerRef.current;
    openedTriggerRef.current = null;
    if (!openTrigger) return;
    const trigger = findTarget(openTrigger) as HTMLElement | null;
    if (trigger?.getAttribute("aria-expanded") === "true") trigger.click();
  }, []);

  const hide = useCallback(() => {
    clearTimers();
    closeOpenedTrigger();
    targetRef.current = null;
    originRef.current = null;
    setRect(null);
    setOrigin(null);
    setDest(null);
    setPhase(null);
  }, [clearTimers, closeOpenedTrigger]);

  const measure = useCallback((): DOMRect | null => {
    const target = targetRef.current;
    if (!target) return null;
    const el = findTarget(target);
    const next = el ? el.getBoundingClientRect() : null;
    setRect(next);
    return next;
  }, []);

  const defaultOrigin = useCallback((): Point => {
    const aside = document.querySelector('[aria-label="Help"]');
    if (aside) {
      const r = aside.getBoundingClientRect();
      return { x: r.right - 12, y: r.top + Math.min(220, r.height * 0.35) };
    }
    const dock = parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--panel-dock-left")
    );
    const left = Number.isFinite(dock) ? dock : 64;
    return { x: left + HELP_PANEL_WIDTH - 12, y: window.innerHeight * 0.35 };
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<SpotlightDetail>).detail ?? {};
      const target = detail.target;
      if (!target) return;

      clearTimers();
      closeOpenedTrigger();
      const flightId = ++flightIdRef.current;

      const steps: FlightStep[] =
        detail.openTrigger && detail.openTrigger !== target
          ? [
              { target: detail.openTrigger, openAfter: true },
              { target },
            ]
          : detail.openTrigger
            ? // Same control: ring it, then click — the click is the answer.
              [{ target: detail.openTrigger, openAfter: true }]
            : [{ target }];

      const startOrigin = detail.origin ?? defaultOrigin();
      originRef.current = startOrigin;
      setOrigin(startOrigin);
      setDest(null);
      setPhase(null);
      setRect(null);
      setIsFinalStep(steps.length === 1);

      const schedule = (ms: number, fn: () => void) => {
        pendingTimersRef.current.push(setTimeout(fn, ms));
      };

      const waitUntilSettled = (tourTarget: string, then: () => void) => {
        const started = Date.now();
        let lastTop = NaN;
        let lastLeft = NaN;
        let stableMs = 0;
        const tick = () => {
          if (flightId !== flightIdRef.current) return;
          const targetEl = findTarget(tourTarget);
          if (!targetEl) {
            hide();
            return;
          }
          const r = targetEl.getBoundingClientRect();
          const elapsed = Date.now() - started;
          const moved =
            Number.isNaN(lastTop) ||
            Math.abs(r.top - lastTop) > 0.5 ||
            Math.abs(r.left - lastLeft) > 0.5;
          if (moved) {
            stableMs = 0;
            lastTop = r.top;
            lastLeft = r.left;
          } else {
            stableMs += SETTLE_TICK_MS;
          }
          if (
            (elapsed >= SETTLE_MIN_MS && stableMs >= SETTLE_NEED_MS) ||
            elapsed >= SETTLE_MAX_MS
          ) {
            then();
            return;
          }
          schedule(SETTLE_TICK_MS, tick);
        };
        schedule(SETTLE_TICK_MS, tick);
      };

      const runStep = (index: number) => {
        if (flightId !== flightIdRef.current) return;
        const step = steps[index];
        if (!step) {
          hide();
          return;
        }
        const final = index === steps.length - 1;
        setIsFinalStep(final);
        targetRef.current = step.target;

        const el = findTarget(step.target);
        if (!el) {
          // Let whoever asked (the Meeting Guide) say why nothing was ringed.
          window.dispatchEvent(
            new CustomEvent("help-spotlight-missing", { detail: { target: step.target } })
          );
          hide();
          return;
        }
        el.scrollIntoView({ behavior: "smooth", block: "center" });

        waitUntilSettled(step.target, () => {
          if (flightId !== flightIdRef.current) return;
          const r = measure();
          if (!r) {
            hide();
            return;
          }
          const to = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          const from = originRef.current ?? to;
          setOrigin(from);
          setDest(to);
          setFlightKey((k) => k + 1);
          setPhase("swirl");

          schedule(SWIRL_MS, () => {
            if (flightId !== flightIdRef.current) return;
            setPhase("ring");
            measure();

            if (final) {
              if (step.openAfter) {
                // Expand in place (e.g. collapsed panel). Fire help-tour-expand
                // so the control sets open=true — a synthetic .click() bubbles to
                // the window dismiss listener and toggles a button back shut.
                // Leave expanded on dismiss.
                schedule(STEP_RING_MS, () => {
                  if (flightId !== flightIdRef.current) return;
                  const trigger = findTarget(step.target) as HTMLElement | null;
                  if (trigger && trigger.getAttribute("aria-expanded") !== "true") {
                    trigger.dispatchEvent(
                      new Event("help-tour-expand", { bubbles: false })
                    );
                  }
                  hideTimerRef.current = setTimeout(hide, DISPLAY_MS);
                });
                return;
              }
              hideTimerRef.current = setTimeout(hide, DISPLAY_MS);
              return;
            }

            // Intermediate: hold the ring, open the menu, then fly to the next target.
            schedule(STEP_RING_MS, () => {
              if (flightId !== flightIdRef.current) return;
              if (step.openAfter) {
                const trigger = findTarget(step.target) as HTMLElement | null;
                if (trigger && trigger.getAttribute("aria-expanded") !== "true") {
                  openedTriggerRef.current = step.target;
                  trigger.click();
                }
              }
              // Next leg starts from this control's center.
              originRef.current = to;
              setPhase(null);
              setDest(null);
              schedule(MENU_OPEN_MS, () => runStep(index + 1));
            });
          });

          schedule(Math.floor(SWIRL_MS / 2), () => {
            if (flightId === flightIdRef.current) measure();
          });
        });
      };

      runStep(0);
    };
    window.addEventListener("help-spotlight", handler);
    return () => window.removeEventListener("help-spotlight", handler);
  }, [clearTimers, closeOpenedTrigger, hide, measure, defaultOrigin]);

  useEffect(() => {
    if (!phase) return;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    // Only the final ring dismisses on click — intermediate clicks open menus.
    if (phase === "ring" && isFinalStep) {
      window.addEventListener("click", hide);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("click", hide);
      window.removeEventListener("keydown", onKey);
    };
  }, [phase, isFinalStep, measure, hide]);

  useEffect(() => clearTimers, [clearTimers]);

  if (!phase || !origin) return null;

  return (
    <AnimatePresence>
      {phase === "swirl" && dest && (
        <SwirlFlight
          key={`swirl-${flightKey}`}
          from={origin}
          to={dest}
          durationMs={SWIRL_MS}
        />
      )}
      {phase === "ring" && rect && (
        <motion.div
          key={`ring-${flightKey}`}
          initial={{ opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25, ease: "easeOut" }}
          className="fixed pointer-events-none z-[9999]"
          style={{
            left: rect.left - SPOTLIGHT_PADDING,
            top: rect.top - SPOTLIGHT_PADDING,
            width: rect.width + SPOTLIGHT_PADDING * 2,
            height: rect.height + SPOTLIGHT_PADDING * 2,
            borderRadius: BORDER_RADIUS,
            border: `2px solid rgba(${AMBER},0.85)`,
            animation: "help-spotlight-pulse 1.6s ease-in-out infinite",
            transition: "left 0.3s ease, top 0.3s ease, width 0.3s ease, height 0.3s ease",
          }}
        >
          <style>{`
            @keyframes help-spotlight-pulse {
              0%, 100% { box-shadow: 0 0 0 4px rgba(${AMBER},0.18), 0 0 20px rgba(${AMBER},0.25); }
              50% { box-shadow: 0 0 0 8px rgba(${AMBER},0.28), 0 0 28px rgba(${AMBER},0.35); }
            }
          `}</style>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Gold comet sampled along a cubic — never strokes the full path, so nothing flashes at the target. */
function SwirlFlight({
  from,
  to,
  durationMs,
}: {
  from: Point;
  to: Point;
  durationMs: number;
}) {
  const [cubic] = useState(() => buildSwirlCubic(from, to));
  const progress = useMotionValue(0);
  const [trail, setTrail] = useState<Point[]>(() => [from]);

  const orbX = useTransform(progress, (p) => cubicPoint(cubic, p).x);
  const orbY = useTransform(progress, (p) => cubicPoint(cubic, p).y);
  const orbRotate = useTransform(progress, [0, 0.65, 1], [0, 220, 720]);
  const ringSize = useTransform(progress, [0, 0.55, 1], [8, 36, 14]);
  const ringOpacity = useTransform(progress, [0, 0.15, 0.8, 1], [0, 0.75, 0.45, 0]);

  useEffect(() => {
    const unsub = progress.on("change", (p) => {
      const points: Point[] = [];
      const start = Math.max(0, p - 0.28);
      for (let i = 0; i < TRAIL_POINTS; i++) {
        const t = start + ((p - start) * i) / (TRAIL_POINTS - 1 || 1);
        points.push(cubicPoint(cubic, t));
      }
      setTrail(points);
    });
    const controls = animate(progress, 1, {
      duration: durationMs / 1000,
      ease: [0.22, 0.61, 0.36, 1],
    });
    return () => {
      unsub();
      controls.stop();
    };
  }, [progress, durationMs, cubic]);

  const trailD =
    trail.length > 1
      ? `M ${trail.map((pt) => `${pt.x} ${pt.y}`).join(" L ")}`
      : "";

  return (
    <div className="fixed inset-0 pointer-events-none z-[9999]" aria-hidden>
      <svg className="absolute inset-0 h-full w-full overflow-visible">
        <defs>
          <filter id="help-swirl-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {trailD && (
          <path
            d={trailD}
            fill="none"
            stroke={`rgba(${AMBER},0.7)`}
            strokeWidth={2.75}
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#help-swirl-glow)"
            opacity={0.9}
          />
        )}
      </svg>
      <motion.div
        className="absolute rounded-full border"
        style={{
          left: orbX,
          top: orbY,
          x: "-50%",
          y: "-50%",
          width: ringSize,
          height: ringSize,
          borderColor: `rgba(${AMBER},0.55)`,
          opacity: ringOpacity,
          rotate: orbRotate,
          boxShadow: `0 0 10px rgba(${AMBER},0.25)`,
        }}
      />
      <motion.div
        className="absolute"
        style={{
          left: orbX,
          top: orbY,
          x: "-50%",
          y: "-50%",
          rotate: orbRotate,
          width: 14,
          height: 14,
          borderRadius: "50%",
          background: `radial-gradient(circle at 35% 35%, #fff6d6 0%, rgba(${AMBER},1) 48%, rgba(${AMBER},0.15) 100%)`,
          boxShadow: `0 0 12px 4px rgba(${AMBER},0.7), 0 0 28px 8px rgba(${AMBER},0.3)`,
        }}
      />
    </div>
  );
}
