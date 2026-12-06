"use client";

/**
 * The fields of one minutes entry — an agenda item's notes, roll call or
 * motion and votes, or a section's notes and motion — without the tile they
 * sit in.
 *
 * Two layouts draw them: the Form editor's stacked tiles and the Cards
 * editor's one-card-at-a-time view. Both need exactly the same fields and
 * fallbacks, so they live here once and each layout supplies its own frame.
 */

import { useState } from "react";
import RichTextEditor from "@/components/rich-text-editor";
import AddMotionButton, { RemoveMotionButton } from "@/components/add-motion-button";
import { useMotionUndo } from "@/components/motion-undo";
import MotionVoteGrid, { type BoardMember } from "@/components/motion-vote-grid";
import MotionTextField from "@/components/motion-text-field";
import RollCallGrid from "@/components/roll-call-grid";
import type { RecordedAtField } from "@/components/recorded-at";
import {
  CLEARED_MOTION,
  snapshotMotion,
  hasRecordedMotion,
  itemOffersAddMotion,
  sectionOffersAddMotion,
  stripHtml,
} from "@/lib/minutes-motion";
import { hasRealContent, type ItemData } from "./use-minutes-data";
import type { MinutesItem } from "@/lib/db/queries";
import type { Section } from "@/lib/types";

/** The item editor's field label ("Description", "Private note"): 1rem,
 *  regular weight, sentence case, muted. Draft Minutes sets its fields the
 *  same way. */
function FieldLabel({ children }: { children: React.ReactNode }) {
  return <span className="block text-[1rem] font-normal text-text-muted">{children}</span>;
}

interface VoteProps {
  boardMembers: BoardMember[];
  /** Who votes last on every motion; pinned to the bottom of the grid. */
  votesLastMemberId: string | null;
  recordedAt: RecordedAtField | null;
  /** Committee meeting: no motion or roll-call fields; the notes carry them. */
  motionsInNotes?: boolean;
}

const COMMITTEE_NOTES_PLACEHOLDER = "Type notes, the motion and the vote…";
const COMMITTEE_ROLL_CALL_PLACEHOLDER = "Type notes and who attended…";

function itemHasAgendaMotion(item: MinutesItem): boolean {
  return item.hasAgendaMotion ?? (item.recommendedAction ?? "").trim().length > 0;
}

/** Whether an item gets a motion box at all. */
function itemShowsMotion(item: MinutesItem, manual: ItemData): boolean {
  const actionType = item.recommendedActionType ?? "MOTION";
  if (actionType === "ROLL_CALL" || actionType === "STATEMENT") return false;
  // Mirror minutes mode (MinutesModePanel): only items with a recommended
  // action get a motion + vote tracker, or one the secretary added. Still
  // show it when motion data was already recorded, so previously saved work
  // is never hidden.
  return itemHasAgendaMotion(item) || hasRecordedMotion(manual);
}

function sectionHasAgendaMotion(section: Pick<Section, "motion" | "hasAgendaMotion">): boolean {
  return section.hasAgendaMotion ?? hasRealContent(section.motion);
}

/** Whether a section gets a motion box at all. */
export function sectionShowsMotion(
  section: Pick<Section, "motion" | "hasAgendaMotion">,
  manual: ItemData,
  motionsInNotes = false
): boolean {
  if (motionsInNotes) return false;
  return sectionHasAgendaMotion(section) || hasRecordedMotion(manual);
}

/** Whether a section offers "Add motion" (no agenda motion, nothing recorded). */
export function sectionOffersAdd(
  section: Pick<Section, "motion" | "hasAgendaMotion">,
  manual: ItemData,
  motionsInNotes = false
): boolean {
  if (motionsInNotes) return false;
  return sectionOffersAddMotion(sectionHasAgendaMotion(section), hasRecordedMotion(manual));
}

export function ItemMinutesFields({
  item,
  manual,
  onUpdate,
  ...votes
}: VoteProps & {
  item: MinutesItem;
  manual: ItemData;
  onUpdate: (fields: Partial<ItemData>) => void;
}) {
  const actionType = item.recommendedActionType ?? "MOTION";
  const isRollCall = !votes.motionsInNotes && actionType === "ROLL_CALL";
  // "Add motion" opens an empty box; once anything is typed or picked the
  // recorded data keeps it open (itemShowsMotion), across reloads too.
  const [adding, setAdding] = useState(false);
  const agendaMotion = itemHasAgendaMotion(item);
  const offersAdd =
    !votes.motionsInNotes &&
    itemOffersAddMotion(item.recommendedActionType, agendaMotion, hasRecordedMotion(manual));
  const showMotion =
    !votes.motionsInNotes && (itemShowsMotion(item, manual) || (adding && offersAdd));
  // What the hidden fields would have held, so the notes ask for it instead.
  const notesCarryMotion =
    votes.motionsInNotes === true &&
    (actionType === "ROLL_CALL" || itemShowsMotion(item, manual));
  const motionUndo = useMotionUndo((_key, snapshot) => onUpdate(snapshot));
  const removeMotion = () => {
    setAdding(false);
    if (hasRecordedMotion(manual)) {
      motionUndo.remember("motion", snapshotMotion(manual));
      onUpdate({ ...CLEARED_MOTION });
    }
  };

  const motionBlock = (isRollCall || showMotion) && (
    <>
      {isRollCall && (
        <RollCallGrid
          members={votes.boardMembers}
          value={manual}
          onChange={(patch) => onUpdate(patch)}
          recordedAt={votes.recordedAt}
          attached
        />
      )}
      {showMotion && (
        <>
          {/* Same fallback as Minutes Mode and the DOCX builder (both use the
              recommended action when no motion was typed), so what's shown
              here always matches what the printed draft will say.
              maxHeight="none": the column already scrolls, so the field
              grows to fit instead of capping into its own inner scrollbar. */}
          <MotionTextField
            value={manual.motionText || item.recommendedAction || ""}
            onChange={(v) => onUpdate({ motionText: v })}
            attached
            label="Motion"
            labelStyle="plain"
            maxHeight="none"
          />
          <MotionVoteGrid
            members={votes.boardMembers}
            value={manual}
            onChange={onUpdate}
            recordedAt={votes.recordedAt}
            attached
            votesLastMemberId={votes.votesLastMemberId}
          />
          {!agendaMotion && <RemoveMotionButton onClick={removeMotion} />}
        </>
      )}
    </>
  );

  return (
    <>
      {/* Same fallback as Minutes Mode (MinutesModePanel): when nothing has
          been typed here yet, show the item's own description rather than a
          blank box, so the editor agrees with what was on screen during the
          meeting. Untouched, this never gets saved — onChange only fires on
          an actual edit. Not `attached`: it is its own white box, text tools
          as its header, like the item editor's Description field. */}
      <RichTextEditor
        content={manual.notes || (item.description && hasRealContent(item.description) ? item.description : "")}
        onChange={(html) => {
          if (html !== manual.notes) onUpdate({ notes: html });
        }}
        placeholder={
          !notesCarryMotion
            ? "No notes recorded yet"
            : actionType === "ROLL_CALL"
              ? COMMITTEE_ROLL_CALL_PLACEHOLDER
              : COMMITTEE_NOTES_PLACEHOLDER
        }
        features="lists-and-tables"
        headerLabel={<FieldLabel>Notes</FieldLabel>}
      />

      {(isRollCall || showMotion) && (
        <div className="overflow-hidden rounded-lg border border-border-light bg-card">{motionBlock}</div>
      )}
      {!showMotion && motionUndo.strip("motion")}
      {offersAdd && !adding && <AddMotionButton onClick={() => setAdding(true)} />}
    </>
  );
}

export function SectionMinutesFields({
  section,
  manual,
  showNotes = true,
  onUpdate,
  ...votes
}: VoteProps & {
  section: Pick<Section, "motion" | "description" | "hasAgendaMotion">;
  manual: ItemData;
  /** False while the Form editor has the section's notes folded away. */
  showNotes?: boolean;
  onUpdate: (fields: Partial<ItemData>) => void;
}) {
  const notesHtml =
    manual.notes ||
    (section.description && hasRealContent(section.description) ? section.description : "");

  const [adding, setAdding] = useState(false);
  const agendaMotion = sectionHasAgendaMotion(section);
  const offersAdd = sectionOffersAdd(section, manual, votes.motionsInNotes);
  const showMotion =
    sectionShowsMotion(section, manual, votes.motionsInNotes) || (adding && offersAdd);
  const notesCarryMotion = votes.motionsInNotes === true && sectionShowsMotion(section, manual);
  const motionUndo = useMotionUndo((_key, snapshot) => onUpdate(snapshot));
  const removeMotion = () => {
    setAdding(false);
    if (hasRecordedMotion(manual)) {
      motionUndo.remember("motion", snapshotMotion(manual));
      onUpdate({ ...CLEARED_MOTION });
    }
  };

  const motion = showMotion && (
    <>
      {/* Same fallback as Minutes Mode's section motion field: the
          section's own (stripped) motion text when nothing was typed. */}
      <MotionTextField
        value={manual.motionText || stripHtml(section.motion ?? "")}
        onChange={(v) => onUpdate({ motionText: v })}
        attached
        label="Motion"
        labelStyle="plain"
        maxHeight="none"
      />
      <MotionVoteGrid
        members={votes.boardMembers}
        value={manual}
        onChange={onUpdate}
        recordedAt={votes.recordedAt}
        attached
        votesLastMemberId={votes.votesLastMemberId}
      />
      {!agendaMotion && <RemoveMotionButton onClick={removeMotion} />}
    </>
  );

  return (
    <>
      {showNotes && (
        <RichTextEditor
          content={notesHtml}
          onChange={(html) => {
            if (html !== manual.notes) onUpdate({ notes: html });
          }}
          placeholder={notesCarryMotion ? COMMITTEE_NOTES_PLACEHOLDER : "No notes recorded yet"}
          features="lists-and-tables"
          headerLabel={<FieldLabel>Section notes</FieldLabel>}
        />
      )}

      {showMotion && (
        <div className="overflow-hidden rounded-lg border border-border-light bg-card">{motion}</div>
      )}
      {!showMotion && motionUndo.strip("motion")}
      {offersAdd && !adding && (
        <AddMotionButton label="Add section motion" onClick={() => setAdding(true)} />
      )}
    </>
  );
}
