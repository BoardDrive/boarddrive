"use client";

/**
 * The month calendar on signup's "when's your next meeting?" step.
 *
 * Replaces `<input type="date">`. The native field is fine as a form control
 * and wrong as *this* screen's only question: it renders differently in every
 * browser, and on desktop it opens a picker that looks nothing like the rest of
 * the page. Here the month is simply open — the date is the only thing this
 * step asks for, so hiding it behind a control costs a tap and buys nothing.
 *
 * Route-local on purpose. It is styled by the `.su-` block in ./page.tsx, which
 * is scoped to signup. The moment a second screen wants it — the meeting editor
 * and the archive filters both still use native date inputs — it should move to
 * src/components/ and take its colours from tokens instead.
 *
 * No dependency: plain `Date` arithmetic, per CLAUDE.md's "native Date only".
 * (shadcn's Calendar was the obvious alternative and is not an option here —
 * it brings react-day-picker and date-fns, and date-fns is ruled out.)
 *
 * ## Keyboard
 *
 * The native input this replaces could be operated entirely from the keyboard,
 * so this must be too, or the change is a regression for anyone not using a
 * mouse. The grid follows the ARIA date-picker pattern: one tab stop, arrows
 * move by day and week, PageUp/PageDown by month, Home/End to the ends of the
 * week, Enter or Space to choose. Moving off the edge of a month pulls the view
 * with it.
 */

import { useEffect, useMemo, useRef, useState } from "react";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
/** Sunday-first, matching how US school boards publish their calendars. */
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Local midnight for a YYYY-MM-DD string — never `new Date(str)`, which
 *  parses as UTC and lands on the previous day west of Greenwich. */
function parseIso(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getTime() === b.getTime();
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

export interface MeetingCalendarProps {
  /** YYYY-MM-DD, or "" for nothing chosen yet. */
  value: string;
  onChange: (iso: string) => void;
  /** Accessible name for the grid. */
  label: string;
}

export default function MeetingCalendar({ value, onChange, label }: MeetingCalendarProps) {
  const today = useMemo(() => startOfToday(), []);
  const selected = useMemo(() => parseIso(value), [value]);

  /** The day the arrow keys are sitting on — distinct from the chosen one, so
   *  moving around the grid does not keep re-answering the question. */
  const [focusDate, setFocusDate] = useState<Date>(() => selected ?? today);
  const [view, setView] = useState<Date>(
    () => new Date((selected ?? today).getFullYear(), (selected ?? today).getMonth(), 1)
  );
  /** Only move focus when the user drove it — never on first paint, which
   *  would yank the page down to the calendar on arrival. */
  const focusPending = useRef(false);
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusPending.current) return;
    focusPending.current = false;
    gridRef.current
      ?.querySelector<HTMLButtonElement>(`[data-iso="${toIso(focusDate)}"]`)
      ?.focus();
  }, [focusDate]);

  const atFirstMonth =
    view.getFullYear() === today.getFullYear() && view.getMonth() === today.getMonth();

  function goToMonth(delta: number) {
    setView((v) => new Date(v.getFullYear(), v.getMonth() + delta, 1));
  }

  function moveFocus(next: Date) {
    // A meeting that has already happened is not the one being scheduled.
    if (next < today) return;
    focusPending.current = true;
    setFocusDate(next);
    if (next.getFullYear() !== view.getFullYear() || next.getMonth() !== view.getMonth()) {
      setView(new Date(next.getFullYear(), next.getMonth(), 1));
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
    };
    if (e.key in moves) {
      e.preventDefault();
      moveFocus(addDays(focusDate, moves[e.key]));
      return;
    }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const shift = e.key === "Home" ? -focusDate.getDay() : 6 - focusDate.getDay();
      moveFocus(addDays(focusDate, shift));
      return;
    }
    if (e.key === "PageUp" || e.key === "PageDown") {
      e.preventDefault();
      const d = new Date(focusDate);
      d.setMonth(d.getMonth() + (e.key === "PageUp" ? -1 : 1));
      moveFocus(d);
    }
  }

  const leadingBlanks = new Date(view.getFullYear(), view.getMonth(), 1).getDay();
  const daysInMonth = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
  const days = Array.from({ length: daysInMonth }, (_, i) =>
    new Date(view.getFullYear(), view.getMonth(), i + 1)
  );

  // Exactly one day is tabbable, so the grid is a single tab stop.
  const tabTarget =
    days.find((d) => sameDay(d, focusDate)) ??
    days.find((d) => selected && sameDay(d, selected)) ??
    days.find((d) => d >= today) ??
    days[0];

  return (
    <div className="su-cal">
      <div className="su-cal-head">
        <span className="su-cal-month" aria-live="polite">
          {MONTHS[view.getMonth()]} {view.getFullYear()}
        </span>
        <span className="su-cal-nav">
          <button
            type="button"
            onClick={() => goToMonth(-1)}
            disabled={atFirstMonth}
            aria-label="Previous month"
          >
            &#8249;
          </button>
          <button type="button" onClick={() => goToMonth(1)} aria-label="Next month">
            &#8250;
          </button>
        </span>
      </div>

      <div className="su-cal-dow" aria-hidden="true">
        {WEEKDAYS.map((d) => (
          <span key={d}>{d.slice(0, 1)}</span>
        ))}
      </div>

      <div
        ref={gridRef}
        className="su-cal-grid"
        role="listbox"
        aria-label={label}
        onKeyDown={onKeyDown}
      >
        {Array.from({ length: leadingBlanks }, (_, i) => (
          <span key={`blank-${i}`} className="su-cal-day su-cal-blank" />
        ))}
        {days.map((day) => {
          const past = day < today;
          const isSelected = !!selected && sameDay(day, selected);
          const classes = ["su-cal-day"];
          if (isSelected) classes.push("is-selected");
          return (
            <button
              key={day.getDate()}
              type="button"
              role="option"
              data-iso={toIso(day)}
              className={classes.join(" ")}
              disabled={past}
              tabIndex={tabTarget && sameDay(day, tabTarget) ? 0 : -1}
              aria-selected={isSelected}
              aria-current={sameDay(day, today) ? "date" : undefined}
              aria-label={day.toLocaleDateString(undefined, {
                weekday: "long", month: "long", day: "numeric", year: "numeric",
              })}
              onClick={() => {
                setFocusDate(day);
                onChange(toIso(day));
              }}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}
