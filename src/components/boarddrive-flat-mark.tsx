/**
 * BoardDrive's flat folder icon — navy with the red, yellow and green dots —
 * for small marks beside text (headers, cards, buttons), where the 3D mascot's
 * face turns to mush. Fixed colours, so it belongs on a light surface. Served
 * from `public/boarddrive-flat-mark.svg`, which is also what the animated
 * loaders fall back to under `prefers-reduced-motion`.
 */
import { cn } from "@/lib/utils";

export default function BoardDriveFlatMark({ className }: { className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/boarddrive-flat-mark.svg"
      alt=""
      aria-hidden="true"
      className={cn("block shrink-0 object-contain", className)}
    />
  );
}
