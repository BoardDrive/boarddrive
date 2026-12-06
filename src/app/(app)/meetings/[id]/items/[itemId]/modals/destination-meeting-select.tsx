"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

function formatMeetingDate(date: string) {
  return new Date(date + "T00:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export type DestinationMeetingOption = {
  id: string;
  title: string;
  date: string;
};

/** Collapsed dropdown; trigger is tall enough for date/title + “(current)” on two lines. */
export function DestinationMeetingSelect({
  id,
  meetings,
  value,
  onChange,
  currentMeetingId,
}: {
  id?: string;
  meetings: DestinationMeetingOption[];
  value: string;
  onChange: (meetingId: string) => void;
  /** Move modal: marks the item’s home meeting in the trigger and menu. */
  currentMeetingId?: string;
}) {
  const selected = meetings.find((m) => m.id === value);

  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        id={id}
        className="h-auto min-h-10 w-full items-start gap-2 whitespace-normal rounded-lg px-3 py-2.5 font-medium shadow-none focus-visible:ring-2 md:text-[0.9375rem] [&>span]:line-clamp-none"
        style={{
          background: "var(--surface)",
          color: "var(--text)",
          borderColor: "var(--border)",
        }}
      >
        {selected ? (
          <MeetingChoiceLines
            date={selected.date}
            title={selected.title}
            showCurrent={!!currentMeetingId && selected.id === currentMeetingId}
          />
        ) : (
          <div style={{ color: "var(--text-muted)" }}>Select a meeting…</div>
        )}
      </SelectTrigger>
      <SelectContent className="z-[60] max-w-[var(--radix-select-trigger-width)]">
        {meetings.map((m) => (
          <SelectItem key={m.id} value={m.id} className="items-start py-2.5 pr-8">
            <MeetingChoiceLines
              date={m.date}
              title={m.title}
              showCurrent={!!currentMeetingId && m.id === currentMeetingId}
            />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function MeetingChoiceLines({
  date,
  title,
  showCurrent,
}: {
  date: string;
  title: string;
  showCurrent: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-start text-left leading-snug">
      <span className="block">{formatMeetingDate(date)} — {title}</span>
      {showCurrent && (
        <span className="mt-0.5 block font-normal" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
          (current)
        </span>
      )}
    </div>
  );
}
