"use client";

import { Printer, Download } from "lucide-react";
import type { ReactNode } from "react";

import {
  buttonVariants,
  MEETING_TILE_ICON,
  MEETING_TILE_ICON_STROKE,
  MEETING_TILE_LABEL,
} from "@/components/ui/button";
import { ResponsiveMenu } from "@/components/responsive-menu";
import { cn } from "@/lib/utils";
import { useRole } from "@/lib/role-context";
import { DEMO_SLUG } from "@/lib/demo/constants";
import { useDownload } from "@/lib/use-download";
import { ProBadge } from "@/components/pro-badge";
import {
  MENU_ITEM_CLASS,
  MENU_ITEM_PLAIN_CLASS,
  MENU_SECTION_LABEL_CLASS,
} from "./meeting-menu-types";

interface MeetingPrintMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  isAdminOrAbove: boolean;
  /** Board Agenda download. Defaults to `isAdminOrAbove`; the dashboard also
   *  passes true for board members, whom /agenda-pdf?version=board serves. */
  showBoardAgenda?: boolean;
  /** SUPERUSER, or a board-level viewer on a meeting whose summary is shared
   *  with the board — and only where the district has the AI toggle on. */
  showSummaryPdf: boolean;
  hasApprovedMinutes: boolean;
  onSelectPacket: (mode: "board" | "public") => void;
  triggerClass: string;
  panelClass: string;
  /**
   * Replace the Print tile — used by the quick-view header so the popover
   * anchors to that icon instead of the edit-page tile.
   */
  customTrigger?: ReactNode;
  menuAlign?: "start" | "center" | "end";
  menuAlignOffset?: number;
  menuCollisionPadding?: number | Partial<Record<"top" | "right" | "bottom" | "left", number>>;
}

/**
 * The "Print" menu — downloads follow visibility, not meeting CRUD. Every role
 * that can reach the edit page gets the Public Agenda; the private-content
 * downloads are gated individually below.
 */
export default function MeetingPrintMenu({
  open,
  onOpenChange,
  meetingId,
  isAdminOrAbove,
  showBoardAgenda = isAdminOrAbove,
  showSummaryPdf,
  hasApprovedMinutes,
  onSelectPacket,
  triggerClass,
  panelClass,
  customTrigger,
  menuAlign,
  menuAlignOffset,
  menuCollisionPadding,
}: MeetingPrintMenuProps) {
  const { isProEnabled, tenantSlug } = useRole();
  const isDemo = tenantSlug === DEMO_SLUG;
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const { download: downloadPdf } = useDownload();

  /** Closes the menu, then kicks off a download. */
  const download = (path: string, label: string) => {
    if (isDemo) return;
    onOpenChange(false);
    downloadPdf(`${prefix}/api/meetings/${meetingId}${path}`, { label });
  };

  return (
    <ResponsiveMenu
      open={open}
      onOpenChange={onOpenChange}
      title="Print and download"
      panelClassName={panelClass}
      align={menuAlign}
      alignOffset={menuAlignOffset}
      collisionPadding={menuCollisionPadding}
      trigger={
        customTrigger ?? (
          <button
            type="button"
            aria-label="Print agenda"
            data-tour="edit-print"
            className={cn(
              // Soft at every width, matching the dashboard's Print buttons.
              // This used to force dark navy below `md` and drop to soft above
              // it, so Print changed colour as the viewport crossed the
              // breakpoint — keep it single-variant.
              buttonVariants({ variant: "soft" }),
              triggerClass
            )}
          >
            <Printer className={cn("hidden md:block", MEETING_TILE_ICON)} strokeWidth={MEETING_TILE_ICON_STROKE} />
            <span className={cn("hidden md:block", MEETING_TILE_LABEL)}>
              Print
            </span>
            <Printer className="md:hidden size-4 shrink-0" strokeWidth={1.75} />
            <span className="md:hidden">Print</span>
          </button>
        )
      }
    >
      <div className="p-4">
        {/* Agendas — available on all plans */}
        <div className={MENU_SECTION_LABEL_CLASS}>Agendas</div>
        <div className="space-y-0.5">
          <button
            type="button"
            disabled={isDemo}
            onClick={() => download("/agenda-pdf", "Agenda PDF")}
            className={cn(
              MENU_ITEM_PLAIN_CLASS,
              "disabled:cursor-not-allowed disabled:opacity-60"
            )}
          >
            <Download size={14} />
            Public Agenda (pdf)
          </button>
          {showBoardAgenda && (
            <button
              type="button"
              disabled={isDemo}
              onClick={() => download("/agenda-pdf?version=board", "Board Agenda")}
              className={cn(
                MENU_ITEM_PLAIN_CLASS,
                "disabled:cursor-not-allowed disabled:opacity-60"
              )}
            >
              <Download size={14} />
              Board Agenda (pdf)
            </button>
          )}
        </div>

        {/* Packets — Pro only, and ADMIN+ only: both packet versions are built
            from private content, and /api/meetings/[id]/packet 401s below ADMIN. */}
        {isAdminOrAbove && (
          <>
            <div className={cn(MENU_SECTION_LABEL_CLASS, "pt-2 mt-2 border-t border-border")}>
              Packets
            </div>
            <div className="space-y-0.5">
              {(["public", "board"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  data-tour={mode === "board" ? "edit-print-board-packet" : undefined}
                  onClick={() => {
                    if (isDemo) return;
                    onOpenChange(false);
                    onSelectPacket(mode);
                  }}
                  disabled={isDemo || !isProEnabled}
                  className={MENU_ITEM_CLASS}
                >
                  <span className="flex items-center gap-2">
                    <Download size={14} />
                    {mode === "board" ? "Board" : "Public"} Packet (pdf)
                  </span>
                  {!isProEnabled && <ProBadge />}
                </button>
              ))}
            </div>
          </>
        )}

        {/* AI summary — a download, so it lives here with the other
            downloads rather than in the Tools menu. */}
        {showSummaryPdf && (
          <>
            <div className={cn(MENU_SECTION_LABEL_CLASS, "pt-2 mt-2 border-t border-border")}>
              Summaries
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                data-tour="edit-print-ai-summary-pdf"
                onClick={() => download("/summary-pdf", "AI Summary (PDF)")}
                disabled={isDemo || !isProEnabled}
                className={MENU_ITEM_CLASS}
              >
                <span className="flex items-center gap-2">
                  <Download size={14} />
                  AI Summary (pdf)
                </span>
                {!isProEnabled && <ProBadge />}
              </button>
            </div>
          </>
        )}

        {/* Approved minutes — only once a file has been uploaded */}
        {hasApprovedMinutes && (
          <>
            <div className={cn(MENU_SECTION_LABEL_CLASS, "pt-2 mt-2 border-t border-border")}>
              Minutes
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                disabled={isDemo}
                onClick={() => download("/minutes-file/download", "Approved Minutes")}
                className={cn(
                  MENU_ITEM_PLAIN_CLASS,
                  "disabled:cursor-not-allowed disabled:opacity-60"
                )}
              >
                <Download size={14} />
                Approved Minutes
              </button>
            </div>
          </>
        )}
      </div>
    </ResponsiveMenu>
  );
}
