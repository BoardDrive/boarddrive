/**
 * The meeting's date as one chrome-sized tile.
 *
 * The same navy block the dashboard and the agenda-edit hero put beside a
 * meeting, shrunk to the 48px square the editors' top row is built from, so it
 * sits in that row as just another tile. It is what tells you WHICH meeting you
 * are inside once the hero (agenda edit) or the page's own title field (item
 * edit) has scrolled away — and on the item and minutes editors it replaced a
 * full-width meeting strip that carried the title, time and location as well.
 * Time and location were never actionable from inside an item, and the meeting
 * title is a `title` attribute here for the rare district that meets twice in
 * one day.
 *
 * Not a button: there is already a back control two tiles to its left going to
 * the same place, and a second, unlabelled route out of the page is a worse
 * affordance than none.
 */
import { cn } from "@/lib/utils";

export default function MeetingDateTile({
  date,
  meetingTitle,
  className,
}: {
  /** `YYYY-MM-DD`, as the DB stores it. */
  date: string;
  /** Shown on hover, since the tile itself only has room for a date. */
  meetingTitle?: string;
  className?: string;
}) {
  // Parsed at local midnight — a bare `new Date("2026-09-21")` is UTC, which
  // lands on the 20th for every district west of Greenwich.
  const d = new Date(date + "T00:00:00");
  if (Number.isNaN(d.getTime())) return null;

  const month = d.toLocaleDateString("en-US", { month: "short" }).toUpperCase();
  const day = d.getDate().toString().padStart(2, "0");
  const full = d.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  return (
    <div
      className={cn(
        "flex size-12 shrink-0 flex-col items-center justify-center rounded-lg bg-primary-900 leading-none text-white",
        className
      )}
      title={meetingTitle ? `${meetingTitle} · ${full}` : full}
    >
      <span
        aria-hidden
        className="font-sans text-[9px] font-[660] uppercase tracking-[.09em] text-white/70"
      >
        {month}
      </span>
      <span
        aria-hidden
        className="mt-[3px] font-sans text-[1.375rem] font-[680] tracking-[-0.035em] tabular-nums"
      >
        {day}
      </span>
      <span className="sr-only">{meetingTitle ? `${meetingTitle}, ${full}` : full}</span>
    </div>
  );
}
