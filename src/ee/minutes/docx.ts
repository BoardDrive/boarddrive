/**
 * Build .docx files from structured minutes JSON and board brief text.
 */
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
  Table,
  TableRow,
  TableCell,
  WidthType,
  ShadingType,
  PageBreak,
  Bookmark,
} from "docx";
import type { MinutesOutput, MinutesAgendaItem } from "@/ee/ai/minutes-shared";

const FONT = "Aptos";
const MARGIN = 720; // 0.5 inch in twips

interface MinutesDocxArgs {
  minutes: MinutesOutput;
  meetingTitle: string;
  meetingDate: string;
  districtName: string;
}

interface BriefDocxArgs {
  briefText: string;
  meetingTitle: string;
  meetingDate: string;
  districtName: string;
}

// ---------------------------------------------------------------------------
// Low-level helpers
// ---------------------------------------------------------------------------

function run(
  text: string,
  opts: { bold?: boolean; italic?: boolean; color?: string; size?: number } = {}
): TextRun {
  return new TextRun({
    text,
    bold: opts.bold,
    italics: opts.italic,
    color: opts.color,
    size: opts.size,
    font: { name: FONT },
  });
}

function plain(text: string, opts: { bold?: boolean; italic?: boolean } = {}): Paragraph {
  return new Paragraph({
    spacing: { before: 80, after: 100 },
    children: [run(text, opts)],
  });
}

function bullet(text: string): Paragraph {
  return new Paragraph({
    bullet: { level: 0 },
    spacing: { after: 60 },
    children: [run(text)],
  });
}

function h2(text: string, bookmarkName?: string): Paragraph {
  const children =
    bookmarkName !== undefined
      ? [new Bookmark({ id: bookmarkName, children: [run(text, { bold: true })] })]
      : [run(text, { bold: true })];
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 260, after: 100 },
    children,
  });
}

function h3(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_3,
    spacing: { before: 160, after: 80 },
    children: [run(text)],
  });
}

function space(): Paragraph {
  return new Paragraph({ spacing: { after: 120 }, children: [run(" ")] });
}

/**
 * Says, in the document itself, that a model wrote it.
 *
 * Document metadata does not carry this: `creator` and `description` are two
 * menus deep in Word and absent entirely from a print-out. Placed in the
 * header, above the body, so it cannot be mistaken for part of the record.
 */
function provenance(note: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: 240 },
    children: [run(note, { italic: true, size: 18, color: "595959" })],
  });
}

function header(
  districtName: string,
  meetingTitle: string,
  meetingDate: string,
  subtitle: string,
  provenanceNote: string
): Paragraph[] {
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      heading: HeadingLevel.TITLE,
      spacing: { after: 100 },
      children: [run(districtName, { bold: true })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 80 },
      children: [run(meetingTitle, { bold: true, size: 28 })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 80 },
      children: [run(meetingDate)],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 80 },
      children: [run(subtitle, { italic: true })],
    }),
    provenance(provenanceNote),
  ];
}

// ---------------------------------------------------------------------------
// Vote helpers
// ---------------------------------------------------------------------------

function categorizeVote(vote: string): "affirmative" | "negative" | "abstain" {
  const v = vote.toLowerCase().trim();
  if (["yes", "aye", "yea", "for"].includes(v)) return "affirmative";
  if (["no", "nay", "against", "opposed"].includes(v)) return "negative";
  return "abstain";
}

// ---------------------------------------------------------------------------
// Motions summary table (first page)
// ---------------------------------------------------------------------------

function tableCell(
  text: string,
  opts: { bold?: boolean; color?: string; shaded?: boolean } = {}
): TableCell {
  return new TableCell({
    shading: opts.shaded
      ? { type: ShadingType.SOLID, fill: "D6E4F0" }
      : undefined,
    margins: { top: 80, bottom: 80, left: 120, right: 120 },
    children: [
      new Paragraph({
        spacing: { before: 60, after: 60 },
        children: [run(text, { bold: opts.bold, color: opts.color })],
      }),
    ],
  });
}

function motionsSummaryPage(minutes: MinutesOutput): Array<Paragraph | Table> {
  const elements: Array<Paragraph | Table> = [];

  const allMotions: Array<{
    itemTitle: string;
    motionText: string;
    result: string;
    carried: boolean | null;
  }> = [];

  for (const item of minutes.agendaItems) {
    for (const m of item.motions ?? []) {
      if (m.voteResult) {
        const { result, votesFor, votesAgainst, abstentions } = m.voteResult;
        allMotions.push({
          itemTitle: item.title,
          motionText: m.text,
          result: `${result}  ${votesFor}–${votesAgainst}–${abstentions}`,
          carried: result === "CARRIED",
        });
      } else {
        allMotions.push({
          itemTitle: item.title,
          motionText: m.text,
          result: "No vote recorded",
          carried: null,
        });
      }
    }
  }

  elements.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 0, after: 160 },
      children: [run("Motions Summary", { bold: true })],
    })
  );

  if (allMotions.length === 0) {
    elements.push(
      new Paragraph({
        spacing: { after: 120 },
        children: [run("No motions recorded for this meeting.", { italic: true })],
      })
    );
  } else {
    const headerRow = new TableRow({
      tableHeader: true,
      children: [
        tableCell("Agenda Item", { bold: true, shaded: true }),
        tableCell("Motion", { bold: true, shaded: true }),
        tableCell("Result", { bold: true, shaded: true }),
      ],
    });

    const dataRows = allMotions.map(
      (m) =>
        new TableRow({
          children: [
            tableCell(m.itemTitle),
            tableCell(m.motionText),
            tableCell(m.result, {
              color:
                m.carried === true ? "008000" : m.carried === false ? "CC0000" : "666666",
            }),
          ],
        })
    );

    elements.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [headerRow, ...dataRows],
      })
    );
  }

  // Page break to separate summary from full minutes
  elements.push(
    new Paragraph({ spacing: { after: 0 }, children: [new PageBreak()] })
  );

  return elements;
}

// ---------------------------------------------------------------------------
// Agenda item renderer
// ---------------------------------------------------------------------------

function agendaItemToParagraphs(item: MinutesAgendaItem, index: number): Paragraph[] {
  const paras: Paragraph[] = [];

  const titleText = item.timestamp ? `${item.title}  [${item.timestamp}]` : item.title;
  paras.push(h2(titleText, `agenda_item_${index}`));

  if (item.summary) {
    for (const para of item.summary.split(/\n\n+/)) {
      const trimmed = para.trim();
      if (trimmed) paras.push(plain(trimmed));
    }
  }

  // Defensive: non-strict-mode providers (Vercel/Gemini etc. without
  // response_format=json_schema) can omit these arrays entirely.
  const keyPoints = item.keyPoints ?? [];
  if (keyPoints.length > 0) {
    paras.push(h3("Key Points"));
    for (const kp of keyPoints) {
      const text = kp.timestamp ? `${kp.text}  [${kp.timestamp}]` : kp.text;
      paras.push(bullet(text));
    }
  }

  const motions = item.motions ?? [];
  if (motions.length > 0) {
    paras.push(h3("Motions"));
    for (const m of motions) {
      const motionLine = m.timestamp ? `${m.text}  [${m.timestamp}]` : m.text;
      paras.push(plain(motionLine, { bold: true }));

      if (m.movedBy || m.secondedBy) {
        const parts: string[] = [];
        if (m.movedBy) parts.push(`Moved by: ${m.movedBy}`);
        if (m.secondedBy) parts.push(`Seconded by: ${m.secondedBy}`);
        paras.push(plain(parts.join("  |  "), { italic: true }));
      }

      if (m.voteResult) {
        paras.push(plain(`Vote: ${m.voteResult.details}`, { bold: true }));
        if (m.voteResult.individualVotes?.length) {
          paras.push(
            new Paragraph({
              spacing: { before: 60, after: 60 },
              indent: { left: 360 },
              children: [run("Individual Votes:", { bold: true })],
            })
          );
          for (const v of m.voteResult.individualVotes) {
            const category = categorizeVote(v.vote);
            const symbol =
              category === "affirmative" ? "✓" : category === "negative" ? "✗" : "○";
            const color =
              category === "affirmative"
                ? "008000"
                : category === "negative"
                ? "FF0000"
                : "666666";
            paras.push(
              new Paragraph({
                spacing: { after: 50 },
                indent: { left: 720 },
                children: [
                  run(`${symbol} `, { bold: true, color }),
                  run(`${v.memberName}: ${v.vote}`),
                ],
              })
            );
          }
        }
      }

      paras.push(space());
    }
  }

  const publicComments = item.publicComments ?? [];
  if (publicComments.length > 0) {
    paras.push(h3("Public Comment"));
    for (const c of publicComments) {
      const who = c.speaker ? `${c.speaker}: ` : "";
      paras.push(bullet(`${who}${c.summary}`));
    }
  }

  const followUp = item.followUp ?? [];
  if (followUp.length > 0) {
    paras.push(h3("Follow-Up Items"));
    for (const f of followUp) {
      let text = f.description;
      if (f.assignedTo) text += ` (${f.assignedTo})`;
      if (f.dueDate) text += ` — Due: ${f.dueDate}`;
      paras.push(bullet(text));
    }
  }

  paras.push(space());
  return paras;
}

// ---------------------------------------------------------------------------
// Public builders
// ---------------------------------------------------------------------------

/**
 * Both of these documents leave the app the moment they are built — the minutes
 * become the official record of a public body, the brief is emailed with
 * instructions to distribute it to the community — so each says what wrote it.
 * The minutes note names the approval step, because a draft that reads like a
 * record is the specific way this one goes wrong.
 */
const MINUTES_PROVENANCE =
  "Drafted by AI from the meeting transcript. Not an official record until reviewed, corrected, and approved by the Board.";
const BRIEF_PROVENANCE =
  "Drafted by AI from the meeting minutes. Review for accuracy before distributing.";

export async function buildMinutesDocx(args: MinutesDocxArgs): Promise<Buffer> {
  // The header repeats because the motions summary is its own page — a reader
  // handed only that page needs the same notice as one handed the full minutes.
  const minutesHeader = () =>
    header(args.districtName, args.meetingTitle, args.meetingDate, "Meeting Minutes", MINUTES_PROVENANCE);
  const children: Array<Paragraph | Table> = [
    ...minutesHeader(),
    ...motionsSummaryPage(args.minutes),
    ...minutesHeader(),
  ];

  if (args.minutes.overallSummary) {
    children.push(h2("Meeting Overview"));
    children.push(plain(args.minutes.overallSummary));
    children.push(space());
  }

  const att = args.minutes.attendees;
  if (att && (att.present.length || att.absent.length || att.others.length)) {
    children.push(h2("Attendees"));
    if (att.present.length) {
      children.push(plain("Present:", { bold: true }));
      for (const name of att.present) children.push(bullet(name));
    }
    if (att.absent.length) {
      children.push(plain("Absent:", { bold: true }));
      for (const name of att.absent) children.push(bullet(name));
    }
    if (att.others.length) {
      children.push(plain("Also Present:", { bold: true }));
      for (const name of att.others) children.push(bullet(name));
    }
    children.push(space());
  }

  children.push(...args.minutes.agendaItems.flatMap((item, i) => agendaItemToParagraphs(item, i)));

  const doc = new Document({
    creator: "BoardDrive",
    title: `${args.meetingTitle} — Minutes`,
    description: "Generated meeting minutes",
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: MARGIN,
              right: MARGIN,
              bottom: MARGIN,
              left: MARGIN,
            },
          },
        },
        children,
      },
    ],
  });

  return Packer.toBuffer(doc);
}

export async function buildBriefDocx(args: BriefDocxArgs): Promise<Buffer> {
  const bodyParagraphs: Paragraph[] = [];

  for (const block of args.briefText.split(/\n\n+/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const lines = trimmed.split("\n");
    if (lines.length >= 2) {
      bodyParagraphs.push(h2(lines[0].trim()));
      bodyParagraphs.push(plain(lines.slice(1).join(" ").trim()));
    } else {
      bodyParagraphs.push(plain(trimmed));
    }
    bodyParagraphs.push(space());
  }

  const doc = new Document({
    creator: "BoardDrive",
    title: `${args.meetingTitle} — Board Brief`,
    description: "Board Brief for community distribution",
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: MARGIN,
              right: MARGIN,
              bottom: MARGIN,
              left: MARGIN,
            },
          },
        },
        children: [
          ...header(
            args.districtName,
            args.meetingTitle,
            args.meetingDate,
            "Board Brief",
            BRIEF_PROVENANCE
          ),
          ...bodyParagraphs,
        ],
      },
    ],
  });

  return Packer.toBuffer(doc);
}

