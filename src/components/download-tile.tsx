"use client";

import { useEffect, useRef, useState } from "react";
import { motion, useAnimation, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";
import {
  useDownloadTasks,
  REVEAL_PACE_RATIO,
  type DownloadTask,
} from "@/lib/download-context";
import BoardDriveLoader from "@/components/boarddrive-loader";
import BoardDriveFlatMark from "@/components/boarddrive-flat-mark";

const LOGO_SIZE = 40;
const LOGO_H = (LOGO_SIZE * 560) / 640;

/** The flat folder (viewBox 0 0 640 560), the same art as public/boarddrive-flat-mark.svg. */
const FOLDER_PATH =
  "M60 0 H230 Q262 0 278 30 L290 52 Q298 66 316 66 H580 Q640 66 640 126 V500 Q640 560 580 560 H60 Q0 560 0 500 V60 Q0 0 60 0 Z";
/** The check on the folder's body — public/boarddrive-flat-check.svg has it fixed. */
const CHECK_PATH = "M205 385 L290 470 L450 290";

/**
 * One download tile.
 *
 * Split out of `download-tiles.tsx` so framer-motion lands in this module's
 * chunk rather than the root layout's. The dock itself must stay mounted at all
 * times — the packet modal shrinks toward its corner before any tile exists —
 * so anything imported statically beside it is paid for on every page of the
 * app, login included. A tile only ever exists while a download is running, so
 * loading the animation runtime at that moment is the honest cost.
 */
export default function DownloadTile({ task }: { task: DownloadTask }) {
  const { dismiss, cancel, completeTileEntrance } = useDownloadTasks();
  const reduceMotion = useReducedMotion();
  const bounce = useAnimation();
  const didDoneBounce = useRef(false);
  const total = task.files.length;
  const [revealed, setRevealed] = useState(0);
  const entering = task.tileEntrance === "entering";

  useEffect(() => {
    if (!entering) return;
    const timer = setTimeout(() => completeTileEntrance(task.id), 700);
    return () => clearTimeout(timer);
  }, [entering, task.id, completeTileEntrance]);

  useEffect(() => {
    if (task.status !== "working" || total === 0) return;
    const paceMs = Math.max(630, task.estMs * REVEAL_PACE_RATIO);
    const catchUpMs = Math.min(945, Math.max(368, total * 47));
    const tick = () => {
      const elapsed = Date.now() - task.startedAt;
      let target = Math.min(total - 1, Math.floor((elapsed / paceMs) * total));
      if (task.readyAt != null) {
        const sinceReady = Date.now() - task.readyAt;
        const sprint = Math.min(total - 1, Math.floor((sinceReady / catchUpMs) * total));
        target = Math.max(target, sprint);
      }
      setRevealed((r) => Math.max(r, target));
    };
    tick();
    const id = setInterval(tick, 84);
    return () => clearInterval(id);
  }, [task.status, task.startedAt, task.estMs, task.readyAt, total]);

  const isDone = task.status === "done";
  const isError = task.status === "error";
  const finishing = task.status === "working" && total > 0 && revealed >= total - 1;

  useEffect(() => {
    if (!isDone || didDoneBounce.current) return;
    didDoneBounce.current = true;
    if (reduceMotion) return;
    void bounce.start({
      y: [0, -14, 0, -10, 0, -5, 0],
      transition: {
        duration: 0.9,
        ease: "easeOut",
        times: [0, 0.14, 0.3, 0.46, 0.62, 0.78, 1],
      },
    });
  }, [isDone, bounce, reduceMotion]);

  const eyebrow = isError ? "Couldn't save" : isDone ? "Ready" : "Downloading";
  const update = isError
    ? "Download failed"
    : isDone
      ? "Saved to your Downloads folder"
      : finishing
        ? "Finishing up…"
        : total > 0
          ? (task.files[revealed]?.name ?? "Preparing…")
          : "Preparing…";

  return (
    <motion.div
      className="pointer-events-auto origin-top"
      initial={reduceMotion ? false : { y: "-120%" }}
      animate={{ y: 0 }}
      transition={
        reduceMotion
          ? { duration: 0 }
          : { type: "spring", stiffness: 420, damping: 18, mass: 0.85 }
      }
    >
      <motion.div animate={bounce}>
        {/* rounded-xl matches the dashboard Print/Edit/View tiles. No border —
            the shadow is the edge. */}
        <div className="overflow-hidden rounded-xl bg-card shadow-[0_10px_28px_rgba(0,32,69,0.14)]">
          <div className="relative px-8 pb-3.5 pt-3 text-center">
            <p className="text-[10.5px] font-[670] uppercase tracking-[0.15em] text-text-muted">
              {eyebrow}
            </p>
            <p
              className="mt-1 text-[1.0625rem] font-[680] leading-tight tracking-[-0.025em] text-text"
              style={{ fontFamily: "var(--font-display)" }}
            >
              {task.label}
            </p>
            <button
              type="button"
              onClick={() => (task.status === "working" ? cancel(task.id) : dismiss(task.id))}
              title={task.status === "working" ? "Cancel download" : "Dismiss"}
              className="absolute right-2.5 top-2.5 rounded-lg p-1 text-text-muted transition-opacity hover:opacity-70"
            >
              <X className="size-3.5" strokeWidth={2.5} />
            </button>

            <p
              className="mt-2 min-h-[1.25rem] truncate text-[0.8125rem] leading-snug text-text-muted"
              title={update}
            >
              {update}
            </p>
            <div className="mt-2.5 flex justify-center text-primary-700">
              <div
                className="relative"
                style={{ width: LOGO_SIZE, height: LOGO_H }}
              >
                {task.status === "working" ? (
                  <div className="flex h-full items-center justify-center overflow-visible">
                    <BoardDriveLoader size={LOGO_SIZE} label="Downloading" />
                  </div>
                ) : isDone ? (
                  <svg
                    className="block h-full w-full overflow-visible"
                    viewBox="0 0 640 560"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path fill="#1a365d" d={FOLDER_PATH} />
                    <rect x="0" y="150" width="640" height="34" fill="#fff" />
                    <circle cx="72" cy="80" r="26" fill="#ec4b48" />
                    <circle cx="145" cy="80" r="26" fill="#f5bd2e" />
                    <circle cx="218" cy="80" r="26" fill="#35a853" />
                    <motion.path
                      d={CHECK_PATH}
                      stroke="#fff"
                      strokeWidth={52}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      initial={reduceMotion ? false : { pathLength: 0 }}
                      animate={{ pathLength: 1 }}
                      transition={
                        reduceMotion
                          ? { duration: 0 }
                          : { duration: 0.45, ease: [0.22, 1, 0.36, 1], delay: 0.08 }
                      }
                    />
                  </svg>
                ) : (
                  <BoardDriveFlatMark className="h-full w-full" />
                )}
              </div>
            </div>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
