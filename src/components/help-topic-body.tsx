"use client";

import { Fragment, type ReactNode } from "react";
import {
  Check,
  ClipboardCheck,
  Download,
  GripVertical,
  Lock,
  Mic,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  Search,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Inline icons allowed in help bodies. Syntax: `:icon:name:` (e.g. `:icon:grip:`).
 * Unknown names render as plain text so a typo doesn't blank the paragraph.
 * Keep this list to icons that match a real control the spotlight can point at.
 */
const HELP_ICONS: Record<string, LucideIcon> = {
  grip: GripVertical,
  plus: Plus,
  pencil: Pencil,
  tools: MoreHorizontal,
  printer: Printer,
  download: Download,
  upload: Upload,
  trash: Trash2,
  lock: Lock,
  unlock: Unlock,
  search: Search,
  mic: Mic,
  sparkles: Sparkles,
  check: Check,
  // The minutes editor's AI Review button.
  "clipboard-check": ClipboardCheck,
};

/** Same amber as help-spotlight.tsx comet / pulse ring. */
const SPOTLIGHT_AMBER = "255,185,42";

/** Matches :icon:name: — name is letters/digits/hyphens only. */
const ICON_RE = /:icon:([a-z0-9-]+):/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  ICON_RE.lastIndex = 0;
  while ((match = ICON_RE.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(
        <Fragment key={`${keyPrefix}-t${last}`}>{text.slice(last, match.index)}</Fragment>
      );
    }
    const name = match[1];
    const Icon = HELP_ICONS[name];
    if (Icon) {
      nodes.push(
        <span
          key={`${keyPrefix}-i${match.index}`}
          className="mx-0.5 inline-flex -translate-y-px items-center justify-center rounded-[5px] p-0.5 align-middle"
          style={{
            border: `2px solid rgba(${SPOTLIGHT_AMBER},0.85)`,
            animation: "help-icon-spotlight-pulse 1.6s ease-in-out infinite",
          }}
          aria-label={`${name} icon`}
        >
          <Icon className="size-3.5 text-foreground" strokeWidth={2} aria-hidden />
        </span>
      );
    } else {
      nodes.push(<Fragment key={`${keyPrefix}-u${match.index}`}>{match[0]}</Fragment>);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    nodes.push(<Fragment key={`${keyPrefix}-t${last}`}>{text.slice(last)}</Fragment>);
  }
  return nodes;
}

/**
 * Renders the small markup subset help bodies use: blank-line paragraphs,
 * **bold**, and `:icon:name:` inline icons. Not a markdown library — see
 * CLAUDE.md; building React nodes avoids dangerouslySetInnerHTML.
 */
export function HelpTopicBody({
  body,
  className,
}: {
  body: string;
  className?: string;
}) {
  return (
    <div className={cn("space-y-3", className)}>
      <style>{`
        @keyframes help-icon-spotlight-pulse {
          0%, 100% { box-shadow: 0 0 0 2px rgba(${SPOTLIGHT_AMBER},0.18), 0 0 8px rgba(${SPOTLIGHT_AMBER},0.25); }
          50% { box-shadow: 0 0 0 4px rgba(${SPOTLIGHT_AMBER},0.28), 0 0 12px rgba(${SPOTLIGHT_AMBER},0.35); }
        }
      `}</style>
      {body.split(/\n\n+/).map((para, i) => (
        <p key={i} className="text-sm leading-relaxed text-muted-foreground">
          {para.split("**").map((chunk, j) =>
            j % 2 === 1 ? (
              <strong key={j} className="font-semibold text-foreground">
                {renderInline(chunk, `${i}-${j}`)}
              </strong>
            ) : (
              <Fragment key={j}>{renderInline(chunk, `${i}-${j}`)}</Fragment>
            )
          )}
        </p>
      ))}
    </div>
  );
}
