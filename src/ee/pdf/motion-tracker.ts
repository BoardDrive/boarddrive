import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  pageW, pageH, lm, rm, cw,
  navy, dark, divGray, lightGray,
  wrapText, formatDate, htmlToPlainText,
} from "@/lib/pdf/toc-generator";
import { lastNameKey, splitName } from "@/lib/name-sort";
import { buildStarAssignments, itemStarKey, sectionStarKey, votingOrder } from "@/lib/motion-star";

export interface MotionMember {
  id: string;
  name: string;
}

export interface MotionSection {
  id: string;
  title: string;
  motion?: string | null;
  items: {
    id: string;
    title: string;
    recommendedAction?: string | null;
    recommendedActionType?: "MOTION" | "STATEMENT" | "ROLL_CALL" | null;
  }[];
}

// Strip any existing "A.1." / "1." prefix from an item title so our computed
// section.item label doesn't double up when the editor encoded one already.
function stripItemPrefix(title: string): string {
  return title.replace(/^([A-Z]\.(\d+\.)?|\d+(\.\d+)?\.)\s+/, "");
}

export interface MotionTrackerOptions {
  /**
   * When false, voting tables print blank rows instead of the board roster
   * and roll-call attendance blocks are skipped entirely. For a committee
   * meeting the attendees aren't the board roster and often aren't board
   * members at all, and committees never take a roll-call vote — so there is
   * no fixed list to print or call from. Defaults to true (today's behavior).
   */
  includeNames?: boolean;
}

// Number of blank rows a nameless voting table gets. Committee attendance
// varies meeting to meeting, so this is a generous hand-fill count rather
// than a roster size.
const BLANK_ROW_COUNT = 8;

export async function createMotionTrackingSheet(
  meeting: { id: string; title: string; date: string; sections: MotionSection[] },
  boardMembers: MotionMember[],
  lastMemberId: string | null,
  options: MotionTrackerOptions = {}
): Promise<Uint8Array> {
  const includeNames = options.includeNames ?? true;

  const doc = await PDFDocument.create();
  const bold    = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);

  let page = doc.addPage([pageW, pageH]);
  let y = pageH - 50;

  function newPage() {
    page = doc.addPage([pageW, pageH]);
    y = pageH - 50;
  }

  function ensureSpace(needed: number) {
    if (y - needed < 55) newPage();
  }

  // ── Separate last member (board president) ──────────────────────────────────
  // Each voting table lists members in calling order: the "★" member who votes
  // first on top, the rest following alphabetically by last name, and the chosen
  // last member pinned to the bottom row. The star rotates from table to table,
  // so every table starts with a different member and the secretary reads
  // straight down instead of starting mid-list. None of that applies when the
  // sheet has no fixed roster to order.
  const lastMember = includeNames && lastMemberId
    ? boardMembers.find((m) => m.id === lastMemberId) ?? null
    : null;
  // Who votes first on each motion block, keyed by section/item id. Computed by
  // the shared module so Minutes Mode stars — and orders — the same members.
  const starAssignments = includeNames
    ? buildStarAssignments(meeting.id, meeting.sections, boardMembers, lastMemberId)
    : {};
  // Same list (sorted) used for roll-call attendance, including the president.
  const sortedBoardMembers = [...boardMembers].sort((a, b) =>
    lastNameKey(a.name).localeCompare(lastNameKey(b.name))
  );

  // Placeholder rows for a nameless voting table — blank so attendees can
  // hand-write their own names in.
  const blankRows: MotionMember[] = Array.from({ length: BLANK_ROW_COUNT }, (_, i) => ({
    id: `blank-${i}`,
    name: "",
  }));

  // ── Table layout constants ──────────────────────────────────────────────────
  const tableX        = lm;
  const nameColW      = 120;
  const byYesNoColW   = 38;                              // Motion By, Yes, No — equal
  const abstainColW   = 50;                              // fits the word "Abstain"
  const absentColW    = 50;
  const tableW        = nameColW + 3 * byYesNoColW + abstainColW + absentColW; // 334
  const rowH          = 20;
  const hdrH          = 20;
  const fontSize      = 10;
  const checkSize     = 9;

  // Notes box sits to the right of the voting table, same height
  const notesGap = 12;
  const notesX   = tableX + tableW + notesGap;
  const notesW   = cw - tableW - notesGap;

  // Header (label + title + recommended motion) above each voting table
  const titleFontSize  = 11;
  const titleLineH     = 14;
  const motionFontSize = 9;
  const motionLineH    = 12;
  const titleToMotion  = 6;
  const headerToTable  = 8;
  const blockBottomGap = 18;

  const colMotionBy = tableX + nameColW;
  const colYes      = colMotionBy + byYesNoColW;
  const colNo       = colYes      + byYesNoColW;
  const colAbstain  = colNo       + byYesNoColW;
  const colAbsentVote = colAbstain + abstainColW;

  // ── Page header (meeting title + date on one line) ──────────────────────────
  const headerTitleSize = 13;
  const headerDateSize  = 11;
  const headerDateStr   = formatDate(meeting.date);
  const headerDateW     = regular.widthOfTextAtSize(headerDateStr, headerDateSize);
  page.drawText(meeting.title, {
    x: lm, y, size: headerTitleSize, font: bold, color: navy,
  });
  page.drawText(headerDateStr, {
    x: rm - headerDateW, y, size: headerDateSize, font: regular, color: dark,
  });
  y -= 22;

  /**
   * The Notes box to the right of a voting table — header bar, divider, border.
   *
   * Its header also carries a blank "Time ______" rule. This sheet is filled
   * in by hand during the meeting, so the time of a vote has to be writable
   * here even though Minutes Mode stamps its own on screen; a secretary
   * working on paper has nowhere else to put it. It sits opposite the "Notes"
   * label, on the one strip of the block that was empty.
   */
  function drawNotesBox(tableTop: number, boxBottom: number) {
    const hdrBottom = tableTop - hdrH;
    page.drawRectangle({ x: notesX, y: hdrBottom, width: notesW, height: hdrH, color: divGray });
    page.drawText("Notes", { x: notesX + 6, y: hdrBottom + 6, size: fontSize, font: bold, color: dark });

    const timeRuleW = 62;
    const timeLabel = "Time";
    const timeLabelW = bold.widthOfTextAtSize(timeLabel, fontSize);
    const ruleX = notesX + notesW - 6 - timeRuleW;
    page.drawText(timeLabel, {
      x: ruleX - 4 - timeLabelW, y: hdrBottom + 6, size: fontSize, font: bold, color: dark,
    });
    page.drawRectangle({ x: ruleX, y: hdrBottom + 4, width: timeRuleW, height: 0.6, color: dark });

    page.drawRectangle({ x: notesX, y: hdrBottom, width: notesW, height: 0.5, color: divGray });
    page.drawRectangle({
      x: notesX, y: boxBottom, width: notesW, height: tableTop - boxBottom,
      borderColor: divGray, borderWidth: 0.75,
    });
  }

  // ── Render one motion tracking table block ───────────────────────────────────

  // Right-align "First Last" inside the name column, last name bold.
  // If isStar, draws a "*" at the column's left edge.
  function drawNameCell(name: string, rowY: number, isStar: boolean) {
    const { first, last } = splitName(name);
    const firstStr = first ? first + " " : "";
    const firstW = regular.widthOfTextAtSize(firstStr, fontSize);
    const lastW = bold.widthOfTextAtSize(last, fontSize);
    const xEnd = tableX + nameColW - 6;
    const xStart = Math.max(tableX + 16, xEnd - (firstW + lastW)); // keep room for star
    if (firstStr) {
      page.drawText(firstStr, { x: xStart, y: rowY + 6, size: fontSize, font: regular, color: dark });
    }
    page.drawText(last, { x: xStart + firstW, y: rowY + 6, size: fontSize, font: bold, color: dark });
    if (isStar) {
      page.drawText("*", { x: tableX + 6, y: rowY + 6, size: fontSize + 2, font: bold, color: dark });
    }
  }

  function renderMotionBlock(
    label: string,
    displayTitle: string,
    motionText: string,
    starMemberId: string | null // who votes first; the lastMember row is never starred
  ) {
    // Calling order for THIS table — starred member on top, president last.
    // With no roster to order, just the blank hand-fill rows.
    const members = includeNames
      ? votingOrder(boardMembers, lastMemberId, starMemberId)
      : blankRows;
    const labelW = bold.widthOfTextAtSize(label + "  ", titleFontSize);

    const cleanTitle = stripItemPrefix(displayTitle);
    const titleLines = cleanTitle
      ? wrapText(cleanTitle, bold, titleFontSize, cw - labelW)
      : [""];

    const motionLines = wrapText(htmlToPlainText(motionText), regular, motionFontSize, cw);

    const memberCount = members.length;
    const tableH = hdrH + memberCount * rowH + rowH; // header + members + carried/failed

    const titleBlockH = titleFontSize + (titleLines.length - 1) * titleLineH;
    const motionBlockH = motionLines.length > 0
      ? titleToMotion + motionFontSize + (motionLines.length - 1) * motionLineH
      : 0;
    const blockH = titleBlockH + motionBlockH + headerToTable + tableH + blockBottomGap;

    ensureSpace(blockH);

    // Label + title first line share a baseline
    y -= titleFontSize;
    page.drawText(label, { x: tableX, y, size: titleFontSize, font: bold, color: navy });
    page.drawText(titleLines[0] ?? "", { x: tableX + labelW, y, size: titleFontSize, font: bold, color: dark });
    for (let li = 1; li < titleLines.length; li++) {
      y -= titleLineH;
      page.drawText(titleLines[li], { x: tableX + labelW, y, size: titleFontSize, font: bold, color: dark });
    }

    // Motion text, wrapped
    if (motionLines.length > 0) {
      y -= titleToMotion + motionFontSize;
      page.drawText(motionLines[0], { x: tableX, y, size: motionFontSize, font: regular, color: dark });
      for (let li = 1; li < motionLines.length; li++) {
        y -= motionLineH;
        page.drawText(motionLines[li], { x: tableX, y, size: motionFontSize, font: regular, color: dark });
      }
    }

    y -= headerToTable;
    const tableTop = y;

    // Header row background
    page.drawRectangle({ x: tableX, y: tableTop - hdrH, width: tableW, height: hdrH, color: divGray });

    // "By" header centered in Motion By column
    const byLabel = "By";
    const byW = bold.widthOfTextAtSize(byLabel, fontSize);
    page.drawText(byLabel, {
      x: colMotionBy + (byYesNoColW - byW) / 2,
      y: tableTop - hdrH + 6,
      size: fontSize, font: bold, color: dark,
    });

    // Yes / No / Abstain / Absent headers
    const hdrLabels     = ["Yes", "No", "Abstain", "Absent"];
    const hdrCols       = [colYes, colNo, colAbstain, colAbsentVote];
    const hdrColWidths  = [byYesNoColW, byYesNoColW, abstainColW, absentColW];
    for (let i = 0; i < hdrLabels.length; i++) {
      const lw = bold.widthOfTextAtSize(hdrLabels[i], fontSize);
      page.drawText(hdrLabels[i], {
        x: hdrCols[i] + (hdrColWidths[i] - lw) / 2,
        y: tableTop - hdrH + 6,
        size: fontSize, font: bold, color: dark,
      });
    }

    // Member rows
    for (let r = 0; r < memberCount; r++) {
      const rowY = tableTop - hdrH - (r + 1) * rowH;

      if (r % 2 === 1) {
        page.drawRectangle({ x: tableX, y: rowY, width: tableW, height: rowH, color: rgb(0.96, 0.96, 0.96) });
      }

      // Member name (right-aligned, last name bold). Star marks the rotating
      // "votes first" member; never on the last (president) row.
      const isLastRow = !!lastMember && members[r].id === lastMember.id;
      drawNameCell(members[r].name, rowY, !isLastRow && members[r].id === starMemberId);

      const checkY = rowY + (rowH - checkSize) / 2;

      // Motion By checkbox
      page.drawRectangle({
        x: colMotionBy + (byYesNoColW - checkSize) / 2, y: checkY,
        width: checkSize, height: checkSize,
        borderColor: dark, borderWidth: 0.75,
      });

      // Yes / No / Abstain / Absent checkboxes
      for (const [cx, w] of [[colYes, byYesNoColW], [colNo, byYesNoColW], [colAbstain, abstainColW], [colAbsentVote, absentColW]] as [number, number][]) {
        page.drawRectangle({
          x: cx + (w - checkSize) / 2, y: checkY,
          width: checkSize, height: checkSize,
          borderColor: dark, borderWidth: 0.75,
        });
      }
    }

    // "Motion Carried / Failed" footer row
    const footRowY = tableTop - hdrH - (memberCount + 1) * rowH;
    page.drawRectangle({ x: tableX, y: footRowY, width: tableW, height: rowH, color: divGray });
    const carriedLabel = "Motion Carried / Failed";
    const carriedW = bold.widthOfTextAtSize(carriedLabel, fontSize);
    page.drawText(carriedLabel, {
      x: tableX + nameColW + byYesNoColW - carriedW - 6,
      y: footRowY + 6,
      size: fontSize, font: bold, color: dark,
    });
    for (const cx of [colYes, colNo]) {
      const checkX = cx + (byYesNoColW - checkSize) / 2;
      const checkY = footRowY + (rowH - checkSize) / 2;
      page.drawRectangle({ x: checkX, y: checkY, width: checkSize, height: checkSize, borderColor: dark, borderWidth: 0.75 });
    }

    // Table outer border
    page.drawRectangle({ x: tableX, y: footRowY, width: tableW, height: tableTop - footRowY, borderColor: divGray, borderWidth: 0.75 });

    // Vertical column dividers
    for (const cx of [colMotionBy, colYes, colNo, colAbstain, colAbsentVote]) {
      page.drawRectangle({ x: cx, y: footRowY, width: 0.5, height: tableTop - footRowY, color: divGray });
    }

    // Horizontal row dividers
    for (let r = 0; r <= memberCount; r++) {
      const lineY = tableTop - hdrH - r * rowH;
      page.drawRectangle({ x: tableX, y: lineY, width: tableW, height: 0.5, color: divGray });
    }

    // Bold separator above the last (president) row to remind the secretary
    // this member should vote last. Spans the voting table only; the notes
    // box (right) keeps its plain divider.
    if (lastMember && memberCount >= 1) {
      const lastRowTopY = tableTop - hdrH - (memberCount - 1) * rowH;
      page.drawRectangle({ x: tableX, y: lastRowTopY, width: tableW, height: 1.25, color: dark });
    }

    // ── Notes box (right of voting table, same height) ────────────────────────
    drawNotesBox(tableTop, footRowY);

    y = footRowY - 16;
  }

  // ── Render a roll-call (attendance) table block — Name | Present | Absent ───
  function renderRollCallBlock(
    label: string,
    displayTitle: string,
    actionText: string,
    members: MotionMember[]
  ) {
    const labelW = bold.widthOfTextAtSize(label + "  ", titleFontSize);

    const cleanTitle = stripItemPrefix(displayTitle);
    const titleLines = cleanTitle
      ? wrapText(cleanTitle, bold, titleFontSize, cw - labelW)
      : [""];

    const motionLines = actionText
      ? wrapText(htmlToPlainText(actionText), regular, motionFontSize, cw)
      : [];

    const rcColW = (tableW - nameColW) / 2;
    const colPresent = tableX + nameColW;
    const colAbsent = colPresent + rcColW;

    const memberCount = members.length;
    const tableH = hdrH + memberCount * rowH; // header + members, no carried/failed footer

    const titleBlockH = titleFontSize + (titleLines.length - 1) * titleLineH;
    const motionBlockH = motionLines.length > 0
      ? titleToMotion + motionFontSize + (motionLines.length - 1) * motionLineH
      : 0;
    const blockH = titleBlockH + motionBlockH + headerToTable + tableH + blockBottomGap;

    ensureSpace(blockH);

    y -= titleFontSize;
    page.drawText(label, { x: tableX, y, size: titleFontSize, font: bold, color: navy });
    page.drawText(titleLines[0] ?? "", { x: tableX + labelW, y, size: titleFontSize, font: bold, color: dark });
    for (let li = 1; li < titleLines.length; li++) {
      y -= titleLineH;
      page.drawText(titleLines[li], { x: tableX + labelW, y, size: titleFontSize, font: bold, color: dark });
    }

    if (motionLines.length > 0) {
      y -= titleToMotion + motionFontSize;
      page.drawText(motionLines[0], { x: tableX, y, size: motionFontSize, font: regular, color: dark });
      for (let li = 1; li < motionLines.length; li++) {
        y -= motionLineH;
        page.drawText(motionLines[li], { x: tableX, y, size: motionFontSize, font: regular, color: dark });
      }
    }

    y -= headerToTable;
    const tableTop = y;
    const tableBottom = tableTop - hdrH - memberCount * rowH;

    // Header row background
    page.drawRectangle({ x: tableX, y: tableTop - hdrH, width: tableW, height: hdrH, color: divGray });

    // Present / Absent headers
    const hdrLabels = ["Present", "Absent"];
    const hdrCols = [colPresent, colAbsent];
    for (let i = 0; i < 2; i++) {
      const lw = bold.widthOfTextAtSize(hdrLabels[i], fontSize);
      page.drawText(hdrLabels[i], {
        x: hdrCols[i] + (rcColW - lw) / 2,
        y: tableTop - hdrH + 6,
        size: fontSize, font: bold, color: dark,
      });
    }

    // Member rows
    for (let r = 0; r < memberCount; r++) {
      const rowY = tableTop - hdrH - (r + 1) * rowH;

      if (r % 2 === 1) {
        page.drawRectangle({ x: tableX, y: rowY, width: tableW, height: rowH, color: rgb(0.96, 0.96, 0.96) });
      }

      drawNameCell(members[r].name, rowY, false);

      const checkY = rowY + (rowH - checkSize) / 2;

      for (const cx of [colPresent, colAbsent]) {
        page.drawRectangle({
          x: cx + (rcColW - checkSize) / 2, y: checkY,
          width: checkSize, height: checkSize,
          borderColor: dark, borderWidth: 0.75,
        });
      }
    }

    // Table outer border
    page.drawRectangle({ x: tableX, y: tableBottom, width: tableW, height: tableTop - tableBottom, borderColor: divGray, borderWidth: 0.75 });

    // Vertical column dividers
    for (const cx of [colPresent, colAbsent]) {
      page.drawRectangle({ x: cx, y: tableBottom, width: 0.5, height: tableTop - tableBottom, color: divGray });
    }

    // Horizontal row dividers
    for (let r = 0; r <= memberCount; r++) {
      const lineY = tableTop - hdrH - r * rowH;
      page.drawRectangle({ x: tableX, y: lineY, width: tableW, height: 0.5, color: divGray });
    }

    // Notes box
    drawNotesBox(tableTop, tableBottom);

    y = tableBottom - 16;
  }

  // ── Item and section motion blocks ───────────────────────────────────────────
  // Each block orders its own rows (renderMotionBlock → votingOrder): the ★
  // member first, president last. Roll-call attendance stays alphabetical.
  for (let sIdx = 0; sIdx < meeting.sections.length; sIdx++) {
    const section = meeting.sections[sIdx];

    // Section-level motion (e.g., "motion to approve consent agenda")
    const sectionMotion = section.motion?.trim();
    if (sectionMotion) {
      const label = `${sIdx + 1}.`;
      renderMotionBlock(
        label,
        section.title,
        sectionMotion,
        starAssignments[sectionStarKey(section.id)] ?? null
      );
    }

    for (let iIdx = 0; iIdx < section.items.length; iIdx++) {
      const item = section.items[iIdx];
      const action = item.recommendedAction?.trim() ?? "";
      const actionType = item.recommendedActionType ?? "MOTION";

      // Roll call items always get an attendance table, even with empty action text.
      // Motion items need action text to render a tracker. A nameless sheet has
      // no fixed roster to call roll from, so roll-call items are skipped
      // entirely — this is the committee case, and committees don't take
      // roll-call votes.
      if (actionType === "ROLL_CALL" && !includeNames) continue;
      if (actionType !== "ROLL_CALL" && !action) continue;

      const label = `${sIdx + 1}.${String.fromCharCode(97 + iIdx)}`;

      if (actionType === "ROLL_CALL") {
        renderRollCallBlock(label, item.title, action, sortedBoardMembers);
        continue;
      }

      renderMotionBlock(
        label,
        item.title,
        action,
        starAssignments[itemStarKey(item.id)] ?? null
      );
    }
  }

  // ── Footer on every page ────────────────────────────────────────────────────
  const footerY = 36;
  const dateStr = formatDate(meeting.date);
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.drawRectangle({ x: lm, y: footerY + 12, width: cw, height: 0.5, color: divGray });
    const pageLabel = `Page ${i + 1} of ${pages.length}`;
    p.drawText(pageLabel, {
      x: lm + (cw - regular.widthOfTextAtSize(pageLabel, 8)) / 2,
      y: footerY, size: 8, font: regular, color: lightGray,
    });
    p.drawText(dateStr, {
      x: rm - regular.widthOfTextAtSize(dateStr, 8),
      y: footerY, size: 8, font: regular, color: lightGray,
    });
  });

  return doc.save();
}
