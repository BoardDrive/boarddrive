"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * Collapsed section picker for the Copy and Move modals. A list of buttons
 * grew the modal past the screen on meetings with many sections.
 */
export function DestinationSectionSelect({
  id,
  sections,
  loading,
  value,
  onChange,
}: {
  id: string;
  sections: { id: string; title: string }[];
  loading: boolean;
  /** "" shows the placeholder (Radix Select 2.x treats it as no selection). */
  value: string;
  onChange: (sectionId: string) => void;
}) {
  if (loading) {
    return (
      <p className="py-2.5" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
        Loading sections...
      </p>
    );
  }
  if (sections.length === 0) {
    return (
      <p className="py-2.5" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
        No sections available in this meeting.
      </p>
    );
  }
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        id={id}
        className="h-auto min-h-10 w-full whitespace-normal rounded-lg px-3 py-2.5 text-left font-medium shadow-none focus-visible:ring-2 md:text-[0.9375rem] [&>span]:line-clamp-none"
        style={{
          background: "var(--surface)",
          color: "var(--text)",
          borderColor: "var(--border)",
        }}
      >
        <SelectValue placeholder="Select a section…" />
      </SelectTrigger>
      <SelectContent className="z-[60] max-h-72 max-w-[var(--radix-select-trigger-width)]">
        {sections.map((s) => (
          <SelectItem key={s.id} value={s.id} className="py-2.5 pr-8">
            {s.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
