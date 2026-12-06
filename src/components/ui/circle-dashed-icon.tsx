"use client";

import type { Variants } from "framer-motion";
import { motion, useAnimation } from "framer-motion";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";

import { cn } from "@/lib/utils";

export interface CircleDashedIconHandle {
  startAnimation: () => void;
  stopAnimation: () => void;
}

interface CircleDashedIconProps extends HTMLAttributes<HTMLDivElement> {
  size?: number;
  /** Spin continuously (e.g. while a save is in flight). */
  autoPlay?: boolean;
}

const PATH_VARIANTS: Variants = {
  normal: { opacity: 1 },
  animate: (i: number) => ({
    opacity: [0, 1],
    transition: { delay: i * 0.1, duration: 0.3 },
  }),
};

const SPIN_VARIANTS: Variants = {
  normal: { rotate: 0 },
  animate: {
    rotate: 360,
    transition: { duration: 1.2, repeat: Infinity, ease: "linear" },
  },
};

/**
 * Dashed circle that twinkles its dashes on hover, or spins while `autoPlay`
 * is set (save-in-progress). Same handle API as the other animated nav icons.
 * Uses framer-motion like ArrowLeftIcon / XIcon (not motion/react).
 */
const CircleDashedIcon = forwardRef<
  CircleDashedIconHandle,
  CircleDashedIconProps
>(({ onMouseEnter, onMouseLeave, className, size = 28, autoPlay = false, ...props }, ref) => {
  const pathControls = useAnimation();
  const spinControls = useAnimation();
  const isControlledRef = useRef(false);

  useImperativeHandle(ref, () => {
    isControlledRef.current = true;

    return {
      startAnimation: () => {
        void pathControls.start("animate");
        void spinControls.start("animate");
      },
      stopAnimation: () => {
        void pathControls.start("normal");
        void spinControls.start("normal");
      },
    };
  });

  useEffect(() => {
    if (autoPlay) {
      void spinControls.start("animate");
      void pathControls.start("animate");
    } else {
      void spinControls.start("normal");
      void pathControls.start("normal");
    }
  }, [autoPlay, pathControls, spinControls]);

  const handleMouseEnter = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (isControlledRef.current) {
        onMouseEnter?.(e);
      } else if (!autoPlay) {
        pathControls.start("animate");
      }
    },
    [autoPlay, pathControls, onMouseEnter]
  );

  const handleMouseLeave = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (isControlledRef.current) {
        onMouseLeave?.(e);
      } else if (!autoPlay) {
        pathControls.start("normal");
      }
    },
    [autoPlay, pathControls, onMouseLeave]
  );

  return (
    <div
      className={cn("inline-flex items-center justify-center", className)}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      {...props}
    >
      <motion.svg
        animate={spinControls}
        fill="none"
        height={size}
        initial="normal"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        variants={SPIN_VARIANTS}
        viewBox="0 0 24 24"
        width={size}
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        {[
          "M10.1 2.182a10 10 0 0 1 3.8 0",
          "M13.9 21.818a10 10 0 0 1-3.8 0",
          "M17.609 3.721a10 10 0 0 1 2.69 2.7",
          "M2.182 13.9a10 10 0 0 1 0-3.8",
          "M20.279 17.609a10 10 0 0 1-2.7 2.69",
          "M21.818 10.1a10 10 0 0 1 0 3.8",
          "M3.721 6.391a10 10 0 0 1 2.7-2.69",
          "M6.391 20.279a10 10 0 0 1-2.69-2.7",
        ].map((d, index) => (
          <motion.path
            animate={pathControls}
            custom={index + 1}
            d={d}
            initial="normal"
            key={d}
            variants={PATH_VARIANTS}
          />
        ))}
      </motion.svg>
    </div>
  );
});

CircleDashedIcon.displayName = "CircleDashedIcon";

export { CircleDashedIcon };
