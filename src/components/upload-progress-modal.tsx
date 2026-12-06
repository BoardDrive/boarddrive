"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import BoardDriveFeedLoader from "@/components/boarddrive-feed-loader";

interface UploadProgressModalProps {
  open: boolean;
  fileName?: string;
  progress: number;
  totalFiles: number;
  completedFiles: number;
  done?: boolean;
}

const UPLOAD_PHRASES = [
  "Putting your file in the Drive…",
  "Knocking on Google's door…",
  "Prepping the paperwork…",
  "Reserving a spot on the server…",
  "Packing the bytes into a box…",
];

const PROCESSING_PHRASES = [
  "Reading between the lines…",
  "Teaching the robot to read quietly…",
  "Workshopping a better title…",
  "Auditioning description candidates…",
  "Asking for a catchy name…",
  "Applying the red pen…",
  "Finding the one-line summary…",
];

function useRotatingPhrase(phrases: string[], intervalMs = 2200) {
  const [index, setIndex] = useState(() => Math.floor(Math.random() * phrases.length));
  useEffect(() => {
    const id = setInterval(() => {
      setIndex((i) => (i + 1) % phrases.length);
    }, intervalMs);
    return () => clearInterval(id);
  }, [phrases, intervalMs]);
  return phrases[index];
}

export default function UploadProgressModal({
  open,
  fileName,
  progress,
  totalFiles,
  completedFiles,
  done,
}: UploadProgressModalProps) {
  const phase: "uploading" | "processing" | "done" = done
    ? "done"
    : progress < 10
    ? "uploading"
    : "processing";

  const uploadPhrase = useRotatingPhrase(UPLOAD_PHRASES);
  const processPhrase = useRotatingPhrase(PROCESSING_PHRASES);
  const phrase = phase === "uploading" ? uploadPhrase : processPhrase;

  return (
    <Dialog open={open}>
      <DialogContent
        className="max-w-[440px] p-8"
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
        aria-live="polite"
        aria-busy={!done}
      >
        <DialogTitle className="sr-only">
          {done ? "Upload complete" : "Uploading file"}
        </DialogTitle>
        <div className="flex flex-col items-center text-center">
          {phase === "done" ? (
            <motion.div
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: "spring", stiffness: 260, damping: 18 }}
              style={{ color: "var(--accent-500, #10b981)", width: 64, height: 64 }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            </motion.div>
          ) : (
            /* Same 64px box as the done-state check so the swap does not shift
               the layout: the folder is 64 wide and letterboxes vertically. */
            <div className="flex h-16 items-center justify-center text-[var(--primary-700)]">
              <BoardDriveFeedLoader size={64} />
            </div>
          )}

          {totalFiles > 1 && !done && (
            <p
              className="mt-4"
              style={{ color: "var(--text-light)", fontSize: "0.8125rem", letterSpacing: "0.06em", textTransform: "uppercase" }}
            >
              File {Math.min(completedFiles + 1, totalFiles)} of {totalFiles}
            </p>
          )}

          {fileName && (
            <p
              className={totalFiles > 1 && !done ? "mt-1 truncate w-full" : "mt-4 truncate w-full"}
              style={{ color: "var(--text, #111)", fontSize: "1rem", fontWeight: 600 }}
              title={fileName}
            >
              {fileName}
            </p>
          )}

          <div className="h-12 mt-3 w-full flex items-center justify-center">
            <AnimatePresence mode="wait">
              <motion.p
                key={phase === "done" ? "done" : phrase}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.25 }}
                style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}
              >
                {phase === "done" ? "All set." : phrase}
              </motion.p>
            </AnimatePresence>
          </div>

          <div
            className="w-full rounded-full overflow-hidden mt-2"
            style={{ height: 12, background: "var(--border-light, rgba(0,0,0,0.08))" }}
          >
            <motion.div
              animate={{ width: `${done ? 100 : progress}%` }}
              transition={{ duration: 0.4, ease: "easeOut" }}
              style={{
                height: "100%",
                background: "var(--primary-900, #002045)",
                borderRadius: 999,
              }}
            />
          </div>
          <span
            className="mt-2 tabular-nums"
            style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}
          >
            {done ? 100 : progress}%
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
