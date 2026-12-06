/**
 * Shaping a meeting row into what the agenda PDF generators consume.
 *
 * Extracted from `agenda-pdf/route.ts` because publishing now renders the same
 * document (docs/published-agenda.md): the agenda a district posts and the
 * agenda saved into their Drive at release have to be byte-identical, and the
 * only way to guarantee that is one function producing both. A second copy of
 * this logic would drift the moment either side gained a field.
 *
 * Deliberately pure and free of `@/ee`: it returns the model, and each caller
 * picks its generator — `createBasicPublicAgenda` from `@/lib/pdf` or
 * `createBasicBoardAgenda` from `@/ee`. That keeps the EE import at the call
 * site, so nothing here can reach a null stub in the OSS build.
 *
 * **Redaction lives here.** `boardVersion: false` is what strips private
 * sections, private items and private attachments, so anything rendering a
 * public agenda gets that for free rather than reimplementing it. Callers must
 * still do their own access checks — this shapes a document, it does not decide
 * who may see one.
 */
import { typeLabels } from "@/lib/config";
import type { RecommendedActionType } from "@/lib/types";
import { htmlToPlainText, stripBoilerplateMotion } from "./toc-generator";

/** The meeting shape this needs — `meetingWithRelations()` produces it. */
export interface AgendaModelInput {
  title: string;
  type: string;
  date: string;
  time: string | null;
  location: string | null;
  sections: Array<{
    title: string;
    isPrivate: boolean | null;
    motion: string | null;
    description: string | null;
    descriptionIsPrivate: boolean | null;
    items: Array<{
      title: string;
      status: string;
      isPrivate: boolean | null;
      description: string | null;
      recommendedAction: string | null;
      recommendedActionType?: RecommendedActionType | null;
      aiSummary?: string | null;
      attachments: Array<{
        fileName: string;
        description: string | null;
        isPrivate: boolean | null;
        mimeType: string | null;
      }>;
    }>;
  }>;
}

export interface AgendaModelOptions {
  districtName: string;
  /** Board version includes private content and per-item detail. */
  boardVersion: boolean;
}

function clean(v: string | null | undefined): string | undefined {
  if (!v) return undefined;
  return htmlToPlainText(v) || undefined;
}

/**
 * Fields the board generator renders as rich text (item descriptions with
 * `<table>` grids, section motions and descriptions with paragraphs and lists)
 * go through as raw HTML. Every other field is flattened.
 */
function rawHtml(v: string | null | undefined): string | undefined {
  return v && v.trim() ? v : undefined;
}

export function buildAgendaModel(
  meeting: AgendaModelInput,
  { districtName, boardVersion }: AgendaModelOptions
) {
  const tocSections = meeting.sections.map((s) => ({
    title: s.title,
    isPrivate: s.isPrivate ?? false,
    // The board generator re-parses these as HTML (htmlToRunLines /
    // htmlToBlocks), which splits lines on <p>/<br>/<li>. Flattening first
    // left bare newlines that the parser collapses, so a multi-line consent
    // motion printed as one paragraph.
    motion: boardVersion ? rawHtml(s.motion) : undefined,
    description: boardVersion
      ? rawHtml(s.description)
      : !s.descriptionIsPrivate && !s.isPrivate
        ? clean(s.description)
        : undefined,
    // A private section keeps its title on the public agenda but shows no
    // items — the public is told business exists without being told what.
    items: s.isPrivate && !boardVersion
      ? []
      : s.items.map((i) => {
          // A private item inside a public section keeps its title and loses
          // everything else: description, recommended action, attachments.
          const blank = i.isPrivate && !boardVersion;
          // HTML pastes have no PDF representation.
          const visibleAttachments = blank
            ? []
            : i.attachments.filter(
                (a) => (!a.isPrivate || boardVersion) && a.mimeType !== "text/html-snippet"
              );
          return {
            title: i.title,
            status: i.status,
            attachmentCount: visibleAttachments.length,
            description: boardVersion ? rawHtml(i.description) : undefined,
            recommendedAction: boardVersion
              ? stripBoilerplateMotion(clean(i.recommendedAction))
              : undefined,
            recommendedActionType: boardVersion
              ? (i.recommendedActionType ?? "MOTION")
              : undefined,
            privateNote: boardVersion ? rawHtml(i.aiSummary) : undefined,
            attachments: boardVersion
              ? visibleAttachments.map((a) => ({
                  fileName: a.fileName,
                  description: clean(a.description),
                  isPrivate: a.isPrivate ?? false,
                }))
              : undefined,
          };
        }),
  }));

  const meetingInfo = {
    title: meeting.title,
    type: typeLabels[meeting.type] || meeting.type,
    date: meeting.date,
    time: meeting.time ?? "",
    location: meeting.location ?? "",
    districtName,
  };

  return { tocSections, meetingInfo };
}

/** Download name for an agenda PDF. Also the Drive file name at publish. */
export function agendaPdfFileName(
  meeting: { date: string; title: string },
  boardVersion: boolean
): string {
  const slug = meeting.title.replace(/[^a-zA-Z0-9]/g, "-");
  return `${meeting.date}-${slug}-${boardVersion ? "Board-Agenda" : "Agenda"}.pdf`;
}

/**
 * The board agenda with closed session taken out, for copies that leave the
 * app — the Notify Board email attachment, when the sender picks it.
 *
 * Closed session is treated exactly as the public agenda treats it: a private
 * section keeps its title and loses everything under it, and a private item
 * keeps its title and loses its detail. Those titles are already posted public
 * notice, so this reveals nothing the public agenda does not. Everything else
 * keeps the board detail (descriptions, recommended actions, attachment list),
 * minus private attachments and the staff Private note (`aiSummary`) on every
 * item, which is internal whether or not the item is.
 *
 * Feed the result to `buildAgendaModel` with `boardVersion: true`.
 */
export function openSessionOnly<T extends AgendaModelInput>(meeting: T): T {
  return {
    ...meeting,
    sections: meeting.sections.map((s) =>
      s.isPrivate
        ? { ...s, motion: null, description: null, items: [] }
        : {
            ...s,
            description: s.descriptionIsPrivate ? null : s.description,
            items: s.items.map((i) =>
              i.isPrivate
                ? {
                    ...i,
                    description: null,
                    recommendedAction: null,
                    aiSummary: null,
                    attachments: [],
                  }
                : {
                    ...i,
                    aiSummary: null,
                    attachments: i.attachments.filter((a) => !a.isPrivate),
                  }
            ),
          }
    ),
  };
}
