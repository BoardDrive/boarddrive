/**
 * The motion/roll-call sentence, as runs — the one definition the .docx
 * export builds from.
 *
 * The district picks how a motion is set (`MotionStyle`). The default is a few
 * short lines:
 *
 *   Ruth Delgado made the following motion, which was seconded by Marcus
 *   Chen: “to approve the bills.”
 *   AYES: Marcus Chen, Ruth Delgado.
 *   NAYS: Tom Whitfield.
 *   ABSENT: Ellen Alvarez.
 *   Motion carried. Recorded at 7:26 PM.
 *
 * That is the record. It used to be built
 * only inside `src/ee/minutes/minutes-mode-docx.ts`, which was fine while the
 * only way to see it was to download the file.
 *
 * Output is a run list rather than a string because a renderer needs to know
 * which parts are bold: the docx builds `TextRun`s from them.
 * Plain module — no `docx`, no server-only imports — so a client component can
 * import it.
 */
import { formatRecordedAt } from "@/lib/minutes-recorded-time";

// "present" is roll call's, and a motion's when Absent was unticked for a late
// arrival — it names no list in the motion sentence.
export type Vote = "yes" | "no" | "abstain" | "absent" | "present";
export type MotionResult = "CARRIED" | "FAILED";

/**
 * How a motion reads in the minutes — the district's `minutesMotionStyle`.
 * "lines" is the default; "classic" is the one-paragraph labeled form the
 * minutes used before September 2026.
 */
export const MOTION_STYLES = ["lines", "classic", "summary", "rollcall"] as const;
export type MotionStyle = (typeof MOTION_STYLES)[number];
export const DEFAULT_MOTION_STYLE: MotionStyle = "lines";

export function isMotionStyle(value: unknown): value is MotionStyle {
  return typeof value === "string" && (MOTION_STYLES as readonly string[]).includes(value);
}

/** One span of the sentence. `bold` marks the field names and the verdict. */
export interface MinutesRun {
  text: string;
  bold?: boolean;
  /**
   * This run starts a new line. A motion is set as several lines — who moved
   * what, then AYES, NAYS, ABSTAINED, ABSENT, then the result — and each
   * renderer breaks where this says (the .docx starts a new paragraph). Roll call
   * stays one line.
   */
  newLine?: boolean;
}

/** Group runs into lines at each `newLine`. */
export function runsToLines(runs: MinutesRun[]): MinutesRun[][] {
  const lines: MinutesRun[][] = [];
  for (const r of runs) {
    if (r.newLine || lines.length === 0) lines.push([]);
    lines[lines.length - 1].push(r);
  }
  return lines;
}

/**
 * The motion inside quotation marks, closing on a full stop — the text's own
 * trailing full stop, comma or semicolon is dropped first.
 */
function quotedMotion(text: string): string {
  const bare = text.trim().replace(/[.;,]+$/, "");
  return `\u201C${bare}.\u201D`;
}

/**
 * Everything the sentence reads. Mirrors the motion columns shared by
 * `itemMinutes` and `sectionMinutes`, plus the agenda's own proposed motion
 * as a fallback.
 */
export interface MotionSentenceData {
  motionText: string;
  /**
   * The agenda's proposed motion text (plain). Used as the "Motion:" content
   * when `motionText` is empty but other motion data (movedBy, votes, result)
   * was captured.
   */
  recommendedAction: string;
  /** Item action type (MOTION/ROLL_CALL/STATEMENT). Undefined for sections — always a plain motion. */
  recommendedActionType?: string;
  motionByUserId: string | null;
  secondedByUserId: string | null;
  /** userId → vote. Roll-call rows store "present"/"absent" in the same column. */
  votes: Record<string, Vote>;
  motionResult: MotionResult | null;
  /**
   * When the board acted, from `votedAt`. Printed only when it falls on the
   * meeting's own date — a time first recorded during next-morning review says
   * when it was typed, not when the vote was taken, and the minutes are the
   * last place that distinction should be blurred.
   */
  votedAt?: string | null;
  /**
   * Member ids in the order the votes were called — the motion tracker's row
   * order (`votingOrder` in `src/lib/motion-star.ts`). When present, every
   * name list prints in this order; anyone recorded but not in it (a former
   * member) follows alphabetically. Absent → alphabetical.
   */
  voteOrder?: readonly string[];
}

function nameFor(id: string | null, memberNames: Record<string, string>): string | null {
  if (!id) return null;
  return memberNames[id] ?? "Unknown member";
}

/** Is there anything here to print a sentence about? */
export function hasAnyMotionData(item: MotionSentenceData): boolean {
  if (item.recommendedActionType === "STATEMENT") return false;
  if (item.recommendedActionType === "ROLL_CALL") {
    return item.votes != null && Object.keys(item.votes).length > 0;
  }
  if (item.motionText && item.motionText.trim()) return true;
  if (item.motionByUserId || item.secondedByUserId) return true;
  if (item.motionResult) return true;
  if (item.votes && Object.keys(item.votes).length > 0) return true;
  return false;
}

/**
 * The same entry with every motion and roll-call field emptied, so nothing
 * prints for it — for a committee meeting (`meetings.motionsInNotes`), whose
 * motions and attendance are written in the notes. The agenda's proposed
 * motion goes too, or an untouched one would still print as a motion. The
 * stored rows are not changed; this is only what the export reads.
 */
export function withoutMotionData<T extends MotionSentenceData>(item: T): T {
  return {
    ...item,
    motionText: "",
    recommendedAction: "",
    motionByUserId: null,
    secondedByUserId: null,
    votes: {},
    motionResult: null,
    votedAt: null,
  };
}

/**
 * "Recorded at 6:04 PM." — or "" when there is no time, or when the stored one
 * lands on a different day than the meeting.
 */
function recordedSentence(
  item: MotionSentenceData,
  meetingDate: string,
  timeZone: string,
  verb: string
): string {
  const recorded = formatRecordedAt(item.votedAt, meetingDate, timeZone);
  if (!recorded || recorded.offMeetingDay) return "";
  return `${verb} at ${recorded.text}.`;
}

/**
 * The names for `ids`, in calling order when one is given: ids in `voteOrder`
 * first, in its order, then the rest alphabetically. Without an order, plain
 * alphabetical — the list is printed as-is either way.
 */
function orderedNames(
  ids: string[],
  memberNames: Record<string, string>,
  voteOrder: readonly string[] | undefined
): string[] {
  const nameOf = (id: string) => memberNames[id] ?? "Unknown member";
  if (!voteOrder || voteOrder.length === 0) {
    return ids.map(nameOf).sort((a, b) => a.localeCompare(b));
  }
  const rank = new Map(voteOrder.map((id, i) => [id, i]));
  const called = ids.filter((id) => rank.has(id)).sort((a, b) => rank.get(a)! - rank.get(b)!);
  const rest = ids
    .filter((id) => !rank.has(id))
    .map(nameOf)
    .sort((a, b) => a.localeCompare(b));
  return [...called.map(nameOf), ...rest];
}

/**
 * Split the votes map into the lists the sentence enumerates. Anything else
 * stored (a "present" left by unticking Absent) names no list.
 */
export function tallyVotes(
  votes: Record<string, Vote>,
  memberNames: Record<string, string>,
  voteOrder?: readonly string[]
): { ayes: string[]; nays: string[]; abstains: string[]; absent: string[] } {
  const ids: Record<Exclude<Vote, "present">, string[]> = { yes: [], no: [], abstain: [], absent: [] };
  for (const [userId, vote] of Object.entries(votes ?? {})) {
    if (vote in ids) ids[vote as keyof typeof ids].push(userId);
  }
  return {
    ayes: orderedNames(ids.yes, memberNames, voteOrder),
    nays: orderedNames(ids.no, memberNames, voteOrder),
    abstains: orderedNames(ids.abstain, memberNames, voteOrder),
    absent: orderedNames(ids.absent, memberNames, voteOrder),
  };
}

/**
 * The sentence for one motion or roll call, as runs. Empty when there is
 * nothing recorded — callers render nothing rather than an empty paragraph.
 * `style` is the district's `minutesMotionStyle`; an attendance roll call reads
 * the same in all of them.
 */
export function motionSentenceRuns(
  item: MotionSentenceData,
  memberNames: Record<string, string>,
  meetingDate: string,
  timeZone: string,
  style: MotionStyle = DEFAULT_MOTION_STYLE
): MinutesRun[] {
  if (!hasAnyMotionData(item)) return [];

  if (item.recommendedActionType === "ROLL_CALL") {
    const presentIds: string[] = [];
    const absentIds: string[] = [];
    for (const [userId, val] of Object.entries(item.votes ?? {})) {
      if ((val as string) === "present") presentIds.push(userId);
      else if ((val as string) === "absent") absentIds.push(userId);
    }
    const present = orderedNames(presentIds, memberNames, item.voteOrder);
    const absent = orderedNames(absentIds, memberNames, item.voteOrder);
    const runs: MinutesRun[] = [];
    if (present.length > 0) {
      runs.push({ text: "Present: ", bold: true });
      runs.push({ text: present.join(", ") + ". " });
    }
    if (absent.length > 0) {
      runs.push({ text: "Absent: ", bold: true });
      runs.push({ text: absent.join(", ") + ". " });
    }
    const taken = recordedSentence(item, meetingDate, timeZone, "Roll call taken");
    if (taken) runs.push({ text: taken });
    return runs;
  }

  // Prefer the captured motion text; fall back to the agenda's proposed motion
  // (recommendedAction) when the user voted on a motion without overwriting
  // the textarea placeholder.
  const parts: MotionParts = {
    text:
      (item.motionText && item.motionText.trim()) ||
      (item.recommendedAction && item.recommendedAction.trim()) ||
      "",
    movedBy: nameFor(item.motionByUserId, memberNames),
    secondedBy: nameFor(item.secondedByUserId, memberNames),
    tally: tallyVotes(item.votes, memberNames, item.voteOrder),
    result: item.motionResult === "CARRIED" || item.motionResult === "FAILED" ? item.motionResult : null,
    recorded: recordedSentence(item, meetingDate, timeZone, "Recorded"),
  };

  switch (style) {
    case "classic":
      return classicRuns(parts);
    case "summary":
      return summaryRuns(parts);
    case "rollcall":
      return rollCallRuns(parts, item, memberNames);
    default:
      return linesRuns(parts);
  }
}

/** What every style reads from one motion, resolved once. */
interface MotionParts {
  text: string;
  movedBy: string | null;
  secondedBy: string | null;
  tally: ReturnType<typeof tallyVotes>;
  result: MotionResult | null;
  /** "Recorded at 7:26 PM." or "". */
  recorded: string;
}

/** Appends runs, starting a new line for every `line()` after the first. */
function builder() {
  const runs: MinutesRun[] = [];
  return {
    runs,
    line: (text: string, bold?: boolean) => runs.push({ text, bold, newLine: runs.length > 0 }),
    more: (text: string, bold?: boolean) => runs.push({ text, bold }),
  };
}

/**
 * "classic" — the one-paragraph record districts had before the lines:
 *
 *   Motion: to approve the bills. Moved by: Ruth Delgado. Seconded by: Marcus
 *   Chen.
 *   Ayes: … Nays: … Absent: …
 *   Motion carried. Recorded at 7:26 PM.
 */
function classicRuns(p: MotionParts): MinutesRun[] {
  const runs: MinutesRun[] = [];
  if (p.text) {
    runs.push({ text: "Motion: ", bold: true });
    runs.push({ text: p.text + " " });
  }
  if (p.movedBy) {
    runs.push({ text: "Moved by: ", bold: true });
    runs.push({ text: p.movedBy + ". " });
  }
  if (p.secondedBy) {
    runs.push({ text: "Seconded by: ", bold: true });
    runs.push({ text: p.secondedBy + ". " });
  }
  const { ayes, nays, abstains, absent } = p.tally;
  // The vote and the verdict each start a line; the paragraph above ends there.
  const breakLine = (run: MinutesRun): MinutesRun => {
    const prev = runs[runs.length - 1];
    if (!prev) return run;
    prev.text = prev.text.trimEnd();
    return { ...run, newLine: true };
  };
  if (ayes.length > 0) {
    runs.push(breakLine({ text: "Ayes: ", bold: true }));
    runs.push({ text: ayes.join(", ") + ". " });
  }
  if (abstains.length > 0) {
    runs.push({ text: "Abstains: ", bold: true });
    runs.push({ text: abstains.join(", ") + ". " });
  }
  if (nays.length > 0) {
    runs.push({ text: "Nays: ", bold: true });
    runs.push({ text: nays.join(", ") + ". " });
  }
  if (absent.length > 0) {
    runs.push({ text: "Absent: ", bold: true });
    runs.push({ text: absent.join(", ") + ". " });
  }
  if (p.result) {
    runs.push(breakLine({ text: p.result === "CARRIED" ? "Motion carried." : "Motion failed.", bold: true }));
  }
  if (p.recorded) runs.push({ text: (p.result ? " " : "") + p.recorded });
  return runs;
}

/**
 * "lines" — who moved, who seconded, then the motion, then a line per vote:
 *
 *   Ruth Delgado made the following motion, which was seconded by Marcus
 *   Chen: “to approve the bills.”
 *   AYES: …  /  NAYS: …  /  ABSTAINED: …  /  ABSENT: …
 *   Motion carried. Recorded at 7:26 PM.
 */
function linesRuns(p: MotionParts): MinutesRun[] {
  const { runs, line, more } = builder();

  if (p.text) {
    const who = p.movedBy ? `${p.movedBy} made the following motion` : "The following motion was made";
    const by = p.secondedBy ? `, which was seconded by ${p.secondedBy}` : "";
    line(`${who}${by}: ${quotedMotion(p.text)}`);
  } else if (p.movedBy) {
    line(`${p.movedBy} made a motion${p.secondedBy ? `, which was seconded by ${p.secondedBy}` : ""}.`);
  } else if (p.secondedBy) {
    line(`The motion was seconded by ${p.secondedBy}.`);
  }

  // One line per vote, only when anyone voted that way. Abstentions are
  // listed too: leaving them out would make the record look unanimous.
  const voteLine = (label: string, names: string[]) => {
    if (names.length === 0) return;
    line(`${label}: `, true);
    more(names.join(", ") + ".");
  };
  voteLine("AYES", p.tally.ayes);
  voteLine("NAYS", p.tally.nays);
  voteLine("ABSTAINED", p.tally.abstains);
  voteLine("ABSENT", p.tally.absent);

  if (p.result) {
    line(p.result === "CARRIED" ? "Motion carried." : "Motion failed.", true);
    if (p.recorded) more(" " + p.recorded);
  } else if (p.recorded) {
    line(p.recorded);
  }
  return runs;
}

/** "Motion by Ruth Delgado, seconded by Marcus Chen: “to approve the bills.”" */
function motionByLine(p: MotionParts): string | null {
  const lead = p.movedBy
    ? `Motion by ${p.movedBy}${p.secondedBy ? `, seconded by ${p.secondedBy}` : ""}`
    : p.secondedBy
      ? `Motion seconded by ${p.secondedBy}`
      : p.text
        ? "Motion"
        : null;
  if (lead === null) return null;
  return p.text ? `${lead}: ${quotedMotion(p.text)}` : `${lead}.`;
}

/** "4–1" — ayes then nays. Empty when nobody voted yes or no. */
function countText(t: MotionParts["tally"]): string {
  return t.ayes.length + t.nays.length > 0 ? `${t.ayes.length}\u2013${t.nays.length}` : "";
}

/**
 * The closing line of the tally styles: the verdict with its count, and
 * `exceptions` adds the names that departed from the count.
 */
function verdictRuns(p: MotionParts, exceptions: boolean): MinutesRun[] {
  const { runs, line, more } = builder();
  const count = countText(p.tally);
  if (p.result) {
    line(p.result === "CARRIED" ? "Motion carried" : "Motion failed", true);
    more(count ? ` ${count}.` : ".");
  } else if (count) {
    line("Vote tally", true);
    more(` ${count}.`);
  }
  if (exceptions) {
    const names = (label: string, list: string[]) => {
      if (list.length === 0) return;
      if (runs.length === 0) line(`${label}: `, true);
      else more(` ${label}: `, true);
      more(list.join(", ") + ".");
    };
    names("Nays", p.tally.nays);
    names("Abstained", p.tally.abstains);
    names("Absent", p.tally.absent);
  }
  if (p.recorded) {
    if (runs.length === 0) line(p.recorded);
    else more(" " + p.recorded);
  }
  return runs;
}

/** Joins two run lists, the second starting a new line. */
function lines(first: string | null, rest: MinutesRun[]): MinutesRun[] {
  const out: MinutesRun[] = first ? [{ text: first }] : [];
  rest.forEach((r, i) => out.push(i === 0 && out.length > 0 ? { ...r, newLine: true } : r));
  return out;
}

/**
 * "summary" — the tally, with names only where they depart from it:
 *
 *   Motion by Ruth Delgado, seconded by Marcus Chen: “to approve the bills.”
 *   Motion carried 4–1. Nays: Tom Whitfield. Absent: Ellen Alvarez. Recorded at 7:26 PM.
 */
function summaryRuns(p: MotionParts): MinutesRun[] {
  return lines(motionByLine(p), verdictRuns(p, true));
}

/**
 * "rollcall" — every member's vote on a line of its own, in calling order, for
 * districts whose rules ask for the individual vote:
 *
 *   Motion by Ruth Delgado, seconded by Marcus Chen: “to approve the bills.”
 *   Roll call vote:
 *   Marcus Chen — Aye
 *   Tom Whitfield — Nay
 *   Motion carried 4–1. Recorded at 7:26 PM.
 */
function rollCallRuns(
  p: MotionParts,
  item: MotionSentenceData,
  memberNames: Record<string, string>
): MinutesRun[] {
  const out: MinutesRun[] = [];
  const first = motionByLine(p);
  if (first) out.push({ text: first });
  const word: Partial<Record<Vote, string>> = {
    yes: "Aye",
    no: "Nay",
    abstain: "Abstain",
    absent: "Absent",
  };
  const rank = new Map((item.voteOrder ?? []).map((id, i) => [id, i]));
  const nameOf = (id: string) => memberNames[id] ?? "Unknown member";
  const voters = Object.entries(item.votes ?? {})
    .filter(([, v]) => word[v])
    .sort(([a], [b]) => {
      const ra = rank.get(a);
      const rb = rank.get(b);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return nameOf(a).localeCompare(nameOf(b));
    });
  if (voters.length > 0) {
    out.push({ text: "Roll call vote:", bold: true, newLine: out.length > 0 });
    for (const [id, vote] of voters) {
      out.push({ text: `${nameOf(id)} \u2014 `, newLine: true });
      out.push({ text: word[vote]!, bold: true });
    }
  }
  const verdict = verdictRuns(p, false);
  verdict.forEach((r, i) => out.push(i === 0 && out.length > 0 ? { ...r, newLine: true } : r));
  return out;
}
