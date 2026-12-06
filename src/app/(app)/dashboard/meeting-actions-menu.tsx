"use client";

import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

/**
 * Shared dropdown contents for the dashboard "Print" actions menu (download
 * agendas/packets). Renders shadcn DropdownMenu items only — the caller owns
 * the <DropdownMenu>/<DropdownMenuContent> wrapper. Radix closes the menu on
 * select, so no explicit close handler is needed.
 */
export function MeetingActionsMenuContent({
  meetingId,
  prefix,
  showBoardActions,
  showPacketActions,
  showSummaryAction = false,
  showMinutesAction = false,
  onDownload,
  onPacket,
}: {
  meetingId: string;
  prefix: string;
  /** Board-capable role: also show the Board Agenda action. */
  showBoardActions: boolean;
  /** Pro + board-capable: also show the Public/Board Packet actions. */
  showPacketActions: boolean;
  /** AI item-summary PDF is available to this user for this meeting: show the
   *  "Meeting Summary" download. */
  showSummaryAction?: boolean;
  /** An approved minutes file exists and is visible to this user: show the
   *  "Approved Minutes" download. */
  showMinutesAction?: boolean;
  onDownload: (url: string, opts: { label: string }) => void;
  onPacket: (o: { id: string; mode: "board" | "public" }) => void;
}) {
  return (
    <>
      <DropdownMenuLabel className="text-[0.6875rem] font-bold uppercase tracking-[0.06em] text-text-light">
        Agendas
      </DropdownMenuLabel>
      <DropdownMenuItem
        onSelect={() => onDownload(`${prefix}/api/meetings/${meetingId}/agenda-pdf`, { label: "Agenda PDF" })}
      >
        Public Agenda
      </DropdownMenuItem>
      {showBoardActions && (
        <DropdownMenuItem
          onSelect={() => onDownload(`${prefix}/api/meetings/${meetingId}/agenda-pdf?version=board`, { label: "Board Agenda" })}
        >
          Board Agenda
        </DropdownMenuItem>
      )}
      {showSummaryAction && (
        <DropdownMenuItem
          onSelect={() => onDownload(`${prefix}/api/meetings/${meetingId}/summary-pdf`, { label: "Meeting Summary" })}
        >
          Meeting Summary
        </DropdownMenuItem>
      )}
      {showPacketActions && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[0.6875rem] font-bold uppercase tracking-[0.06em] text-text-light">
            Packets
          </DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => onPacket({ id: meetingId, mode: "public" })}>
            Public Packet
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onPacket({ id: meetingId, mode: "board" })}>
            Board Packet
          </DropdownMenuItem>
        </>
      )}
      {showMinutesAction && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[0.6875rem] font-bold uppercase tracking-[0.06em] text-text-light">
            Minutes
          </DropdownMenuLabel>
          <DropdownMenuItem
            onSelect={() => onDownload(`${prefix}/api/meetings/${meetingId}/minutes-file/download`, { label: "Approved Minutes" })}
          >
            Approved Minutes
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}
