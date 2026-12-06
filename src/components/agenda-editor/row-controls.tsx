"use client";

import { useState } from "react";
import Link from "next/link";
import {
  CircleCheck,
  CircleDashed,
  Lock,
  Paperclip,
  Trash2,
  Unlock,
} from "lucide-react";
import { LockedTooltip } from "@/components/locked-tooltip";
import { cn } from "@/lib/utils";
import { editSize } from "./edit-type";

/** Shared height and corner radius for item-row pills on the agenda editor. */
export const ITEM_ROW_PILL_HEIGHT = 30;
/** 8px (rounded-md) — EXPERIMENT: was 10px / rounded-lg. */
export const ITEM_ROW_PILL_RADIUS = 8;

const ITEM_ROW_PILL_STYLE = {
  height: ITEM_ROW_PILL_HEIGHT,
  minHeight: ITEM_ROW_PILL_HEIGHT,
  borderRadius: ITEM_ROW_PILL_RADIUS,
} as const;

const ITEM_ROW_PILL_CLASS = "shrink-0 rounded-md transition-colors";
/** Horizontal inset shared by attachment, draft/ready, and public/private pills. */
const ITEM_ROW_ATTACHMENT_PAD_X = "px-0.5";

const ITEM_ROW_CONTROL_CLASS =
  `inline-flex items-center justify-center gap-1 ${ITEM_ROW_PILL_CLASS}`;
const ITEM_ROW_ICON_BTN_CLASS =
  `inline-flex items-center justify-center ${ITEM_ROW_PILL_CLASS}`;
const ITEM_ROW_TRASH_BTN_CLASS = `${ITEM_ROW_ICON_BTN_CLASS} transition-all active:scale-90`;
const ITEM_ROW_TRASH_BTN_STYLE = {
  ...ITEM_ROW_PILL_STYLE,
  width: ITEM_ROW_PILL_HEIGHT,
  background: "var(--surface-container-highest, #e0e3e5)",
} as const;
const ITEM_ROW_TRASH_ICON_COLOR = "#c96868";

/** Label type inside draft/ready and public/private pills (icon sits beside it). */
const ITEM_ROW_TOGGLE_LABEL_CLASS =
  "font-semibold select-none uppercase tracking-[0.06em] leading-none";
const ITEM_ROW_TOGGLE_LABEL_STYLE = { fontSize: editSize("pill") } as const;

/**
 * Shared inner layout for draft/ready and public/private: icon in a fixed left
 * slot, then label. Same horizontal inset so the icons line up visually; the
 * slot keeps PUBLIC↔PRIVATE (and DRAFT↔READY) from nudging the glyph.
 */
const ITEM_ROW_TOGGLE_INNER_CLASS =
  "inline-flex items-center gap-1.5 overflow-hidden rounded-md pl-2.5 pr-1.5";
const ITEM_ROW_TOGGLE_ICON_SLOT_CLASS =
  "inline-flex w-4 h-4 shrink-0 items-center justify-center";

// Fixed widths so DRAFT↔READY / PUBLIC↔PRIVATE don't reflow the row.
// Sized to the longer label + icon + shared px-0.5 inset (same as attachment pills).
// rem, not px: the label is rem-sized, so a px box clipped it as text size grew.
export const ITEM_ROW_STATUS_TOGGLE_WIDTH = "5.5rem";
export const ITEM_ROW_PRIVACY_TOGGLE_WIDTH = 88;

const ITEM_ROW_STATUS_TOGGLE_STYLE = {
  ...ITEM_ROW_PILL_STYLE,
  width: ITEM_ROW_STATUS_TOGGLE_WIDTH,
  minWidth: ITEM_ROW_STATUS_TOGGLE_WIDTH,
  maxWidth: ITEM_ROW_STATUS_TOGGLE_WIDTH,
  boxSizing: "border-box" as const,
};

const ITEM_ROW_PRIVACY_TOGGLE_STYLE = {
  ...ITEM_ROW_PILL_STYLE,
  width: ITEM_ROW_PRIVACY_TOGGLE_WIDTH,
  minWidth: ITEM_ROW_PRIVACY_TOGGLE_WIDTH,
  maxWidth: ITEM_ROW_PRIVACY_TOGGLE_WIDTH,
  boxSizing: "border-box" as const,
};

const ITEM_ROW_ATTACHMENT_PILL_STYLE = {
  ...ITEM_ROW_PILL_STYLE,
  width: 68,
  minWidth: 68,
  maxWidth: 68,
  boxSizing: "border-box" as const,
  lineHeight: 1,
  fontSize: editSize("meta"),
};

/** Slot that holds a public or private attachment count pill on the item row. */
export const ITEM_ROW_ATTACHMENT_SLOT_W =
  "w-[5rem] min-w-[5rem] max-w-[5rem] shrink-0";

/** Public-content pills — navy tint, distinct from private burgundy and row grey. */
const PUBLIC_PILL_STYLE = {
  backgroundColor: "var(--info-bg)",
  color: "var(--info)",
} as const;

export function ItemRowTrashButton({ onClick, title }: { onClick: () => void; title: string }) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={ITEM_ROW_TRASH_BTN_CLASS}
      style={ITEM_ROW_TRASH_BTN_STYLE}
      title={title}
    >
      <Trash2
        className="w-4 h-4 transition-colors"
        style={{ color: hovered ? "var(--danger)" : ITEM_ROW_TRASH_ICON_COLOR }}
      />
    </button>
  );
}

export function ItemPrivacyPill({ isPrivate }: { isPrivate: boolean }) {
  return (
    <span
      className="hidden md:inline-flex items-center gap-1.5 overflow-hidden rounded-md pl-2.5 pr-1.5"
      style={{
        ...ITEM_ROW_PRIVACY_TOGGLE_STYLE,
        background: isPrivate ? "var(--private-bg)" : "var(--info-bg)",
      }}
    >
      <span className={ITEM_ROW_TOGGLE_ICON_SLOT_CLASS}>
        {isPrivate
          ? <Lock className="w-4 h-4" style={{ color: "var(--private)" }} />
          : <Unlock className="w-4 h-4" style={{ color: "var(--info)" }} />
        }
      </span>
      <span
        className={`${ITEM_ROW_TOGGLE_LABEL_CLASS} flex-1 min-w-0`}
        style={{
          ...ITEM_ROW_TOGGLE_LABEL_STYLE,
          color: isPrivate ? "var(--private)" : "var(--info)",
        }}
      >
        {isPrivate ? "PRIVATE" : "PUBLIC"}
      </span>
    </span>
  );
}

/**
 * PUBLIC/PRIVATE switch used on section and item rows. When `locked`, the
 * control still shows state but does not toggle; wrap with LockedTooltip when
 * a reason is provided.
 */
export function ItemPrivacyToggle({
  isPrivate,
  onToggle,
  locked = false,
  lockReason,
  title,
  "aria-label": ariaLabel,
  "data-tour": dataTour,
  "data-tour-click": dataTourClick,
}: {
  isPrivate: boolean;
  onToggle?: () => void;
  locked?: boolean;
  lockReason?: string;
  title?: string;
  "aria-label"?: string;
  "data-tour"?: string;
  "data-tour-click"?: string;
}) {
  const button = (
    <button
      type="button"
      onClick={locked ? undefined : onToggle}
      disabled={locked}
      role="switch"
      aria-checked={isPrivate}
      aria-label={ariaLabel ?? (isPrivate ? "Private" : "Public")}
      className="relative shrink-0 flex items-center rounded-md transition-all active:scale-[0.97] p-1 disabled:cursor-not-allowed disabled:active:scale-100 md:p-0"
      style={{ opacity: locked ? 0.65 : 1 }}
      title={title}
      data-tour={dataTour}
      data-tour-click={dataTourClick}
    >
      <span className="md:hidden">
        {isPrivate
          ? <Lock className="w-4 h-4" style={{ color: "var(--private)" }} />
          : <Unlock className="w-4 h-4" style={{ color: "var(--info)" }} />
        }
      </span>
      <ItemPrivacyPill isPrivate={isPrivate} />
    </button>
  );

  if (locked && lockReason) {
    return <LockedTooltip text={lockReason}>{button}</LockedTooltip>;
  }
  return button;
}

/**
 * DRAFT/READY switch — same pill on agenda rows, section text tiles, and the
 * item editor title bar.
 */
export function ItemStatusToggle({
  ready,
  onToggle,
  disabled = false,
  title,
  className,
  "aria-label": ariaLabel,
  "data-tour": dataTour,
}: {
  ready: boolean;
  onToggle: () => void;
  disabled?: boolean;
  title?: string;
  /** Extra classes (e.g. `hidden md:inline-flex` on the item editor). */
  className?: string;
  "aria-label"?: string;
  "data-tour"?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={ready}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (disabled) return;
        onToggle();
      }}
      className={cn(
        ITEM_ROW_TOGGLE_INNER_CLASS,
        "relative shrink-0 transition-all active:scale-[0.97] disabled:cursor-default disabled:active:scale-100",
        className,
      )}
      style={{
        ...ITEM_ROW_STATUS_TOGGLE_STYLE,
        background: ready ? "var(--success-bg, #d1f5e4)" : "#6b7280",
        opacity: disabled ? 0.55 : 1,
      }}
      title={title}
      data-tour={dataTour}
    >
      <span className={ITEM_ROW_TOGGLE_ICON_SLOT_CLASS}>
        {ready ? (
          <CircleCheck className="w-4 h-4" strokeWidth={2} style={{ color: "var(--success, #0a6c44)" }} />
        ) : (
          <CircleDashed className="w-4 h-4" strokeWidth={2} style={{ color: "white" }} />
        )}
      </span>
      <span
        className={`${ITEM_ROW_TOGGLE_LABEL_CLASS} flex-1 min-w-0`}
        style={{
          ...ITEM_ROW_TOGGLE_LABEL_STYLE,
          color: ready ? "var(--success, #0a6c44)" : "white",
        }}
      >
        {ready ? "READY" : "DRAFT"}
      </span>
    </button>
  );
}

/** Read-only status chip when the reader cannot toggle draft/ready. */
export function ItemStatusLabel({ label, background }: { label: string; background: string }) {
  return (
    <span
      className={`relative shrink-0 inline-flex items-center justify-center overflow-hidden rounded-md ${ITEM_ROW_ATTACHMENT_PAD_X}`}
      style={{ ...ITEM_ROW_STATUS_TOGGLE_STYLE, background }}
    >
      <span
        className={ITEM_ROW_TOGGLE_LABEL_CLASS}
        style={{ ...ITEM_ROW_TOGGLE_LABEL_STYLE, color: "white" }}
      >
        {label.toUpperCase()}
      </span>
    </span>
  );
}

export function AttachmentCountPill({
  count,
  isPrivate,
  names,
  editHref,
  onSelect,
  onWarm,
}: {
  count: number;
  isPrivate: boolean;
  names: string;
  editHref?: string;
  onSelect?: () => void;
  onWarm?: () => void;
}) {
  const className = `${ITEM_ROW_CONTROL_CLASS} ${ITEM_ROW_ATTACHMENT_PAD_X} tabular-nums font-medium hover:opacity-90 overflow-hidden`;
  const style = {
    ...ITEM_ROW_ATTACHMENT_PILL_STYLE,
    ...(isPrivate
      ? { backgroundColor: "var(--private-bg)", color: "var(--private)" }
      : PUBLIC_PILL_STYLE),
  };
  const content = (
    <>
      <Paperclip className="w-3 h-3 shrink-0" />
      {isPrivate
        ? <Lock className="w-3 h-3 shrink-0" />
        : <Unlock className="w-3 h-3 shrink-0" />
      }
      {count}
    </>
  );

  if (editHref) {
    return (
      <Link
        href={editHref}
        className={className}
        style={style}
        title={names}
        onPointerEnter={onWarm}
        onPointerDown={onWarm}
        onFocus={onWarm}
      >
        {content}
      </Link>
    );
  }
  if (onSelect) {
    return (
      <button type="button" onClick={onSelect} className={className} style={style} title={names}>
        {content}
      </button>
    );
  }
  return (
    <span className={className} style={style} title={names}>
      {content}
    </span>
  );
}
