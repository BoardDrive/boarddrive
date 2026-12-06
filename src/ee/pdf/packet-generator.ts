import { PDFDocument, type PDFPage } from "pdf-lib";
import {
  createBasicBoardAgenda,
  createBoardAgendaChunk,
  type BoardAgendaChunkSection,
  type BoardAgendaChunkItem,
} from "./agenda-pdf-board";
import { embedAttachmentWithHeader } from "./attachment-header";
import { stampPacketPageNumbers } from "./packet-page-numbers";
import { fileRef, isPdfMergeable } from "@/lib/storage/file-ref";
import { getFileBuffer } from "@/lib/storage/files";
import type { StoredFileRef } from "@/lib/storage/types";
import { typeLabels } from "@/lib/config";
import { htmlToPlainText, stripBoilerplateMotion } from "@/lib/pdf/toc-generator";
import type { Meeting, Section, AgendaItem, Attachment } from "@/lib/types";

// Rich-text fields are stored as HTML from the editor; the PDF generator
// expects plain text, so strip tags/entities before rendering. Mirrors the
// clean() helper used by the board agenda PDF route.
function clean(v: string | null | undefined): string | undefined {
  if (!v) return undefined;
  const text = htmlToPlainText(v);
  return text || undefined;
}

// Item descriptions, section descriptions, and section motions are edited as
// rich text (Tiptap) and can contain <table> markup and inline bold marks;
// the board agenda renderer parses the raw HTML itself to render real grids
// and bold runs, so pass it through unmodified. recommendedAction and
// attachment description are plain-text fields — those go through clean().
function rawHtml(v: string | null | undefined): string | undefined {
  return v && v.trim() ? v : undefined;
}

export interface GenerateBoardPacketOptions {
  // Layout for attachment placement:
  //   "appended"    — agenda first, all attachments after (current default)
  //   "interleaved" — each item's attachments inserted directly after the
  //                   item's agenda page in the merged packet
  layout?: "appended" | "interleaved";

  // Attachment IDs the user has explicitly de-selected in the print-options
  // modal. They are filtered out of both the agenda's attachment list and
  // the merged attachment pages.
  excludedAttachmentIds?: Set<string>;
}

// Returns true if this attachment should appear in the agenda's attachment
// list and (when mergeable) be merged into the packet.
//
// The public version takes out anything private at any level: a private
// section, a private item (which can sit in an open section), or a private
// attachment. Item privacy has to be checked here, not inferred from the
// attachment's own flag: marking an existing item private does not rewrite its
// attachments, so an older file on a closed-session item is still
// isPrivate=false. The packet options modal already hides such files in public
// mode; this keeps the generator safe on its own.
export function isVisible(
  section: Pick<Section, "isPrivate">,
  item: Pick<AgendaItem, "isPrivate">,
  attachment: Attachment,
  boardVersion: boolean,
  excluded: Set<string>,
): boolean {
  if (excluded.has(attachment.id)) return false;
  if (!boardVersion && (section.isPrivate || item.isPrivate || attachment.isPrivate)) {
    return false;
  }
  if (attachment.mimeType === "text/html-snippet") return false;
  return true;
}

// Returns true if a visible attachment can be merged into the packet PDF
// (i.e. it's a PDF with stored bytes on hosted storage or Drive).
// Non-mergeable attachments still appear in the agenda's attachment list.
function isMergeable(attachment: Attachment): boolean {
  return isPdfMergeable(attachment);
}

// Build the TocSection-shaped data the agenda renderer expects, applying
// privacy/exclude filtering. Used by both layout modes.
function buildAgendaSections(
  meetingSections: Section[],
  boardVersion: boolean,
  excluded: Set<string>,
) {
  return meetingSections.map((s) => ({
    title: s.title,
    isPrivate: s.isPrivate,
    motion: boardVersion ? rawHtml(s.motion) : undefined,
    description: boardVersion ? rawHtml(s.description) : undefined,
    items: (s.isPrivate && !boardVersion)
      ? []
      : s.items.map((i) => {
          const visibleAttachments = i.attachments.filter(
            (a) => isVisible(s, i, a, boardVersion, excluded),
          );
          return {
            title: i.title,
            status: i.status,
            attachmentCount: visibleAttachments.length,
            description: boardVersion ? rawHtml(i.description) : undefined,
            recommendedAction: boardVersion ? stripBoilerplateMotion(clean(i.recommendedAction)) : undefined,
            recommendedActionType: boardVersion ? (i.recommendedActionType ?? "MOTION") : undefined,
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
}

// Download all mergeable attachment buffers (hosted or Drive) in parallel.
// Returns a Map keyed by attachment.id; failed downloads are omitted and
// logged so one bad file doesn't prevent others from being fetched.
function storedRef(attachment: Attachment): StoredFileRef | null {
  const ref = fileRef(attachment);
  return ref?.kind === "drive" || ref?.kind === "hosted" ? ref : null;
}

async function loadAttachmentBytes(attachment: Attachment, tenantId: string): Promise<Buffer> {
  const ref = storedRef(attachment);
  if (!ref) throw new Error("Attachment has no stored bytes");
  return getFileBuffer(ref, tenantId);
}

async function prefetchAttachments(
  meeting: Meeting,
  boardVersion: boolean,
  excluded: Set<string>,
  tenantId: string,
): Promise<Map<string, Buffer>> {
  const toFetch: Attachment[] = [];
  for (const section of meeting.sections) {
    for (const item of section.items) {
      for (const attachment of item.attachments) {
        if (isVisible(section, item, attachment, boardVersion, excluded) && isMergeable(attachment)) {
          toFetch.push(attachment);
        }
      }
    }
  }

  const results = await Promise.allSettled(
    toFetch.map(async (a) => {
      // [packet-profile] temporary: per-file download size + latency.
      const s = performance.now();
      const buffer = await loadAttachmentBytes(a, tenantId);
      console.log(
        `[packet-profile] fetch ${a.id} ${(buffer.length / 1024 / 1024).toFixed(2)}MB in ${Math.round(performance.now() - s)}ms`,
      );
      return { id: a.id, buffer };
    }),
  );

  const cache = new Map<string, Buffer>();
  for (const result of results) {
    if (result.status === "fulfilled") {
      cache.set(result.value.id, result.value.buffer);
    } else {
      console.warn("[packet] prefetch failed:", result.reason);
    }
  }
  return cache;
}

// Merge a single attachment's PDF pages into the packet. Logs and skips
// on failure (corrupt PDFs, network errors) so one bad file doesn't kill
// the whole packet.
async function mergeAttachment(
  mergedDoc: PDFDocument,
  section: Section,
  item: AgendaItem,
  attachment: Attachment,
  boardVersion: boolean,
  tenantId: string,
  cache?: Map<string, Buffer>,
) {
  try {
    const fileBuffer = cache?.get(attachment.id) ?? await loadAttachmentBytes(attachment, tenantId);
    // [packet-profile] temporary: per-attachment pdf-lib merge cost (cache hit,
    // so this excludes the download timed in prefetchAttachments).
    const s = performance.now();
    if (boardVersion) {
      await embedAttachmentWithHeader(mergedDoc, fileBuffer, {
        sectionTitle: section.title,
        itemTitle: item.title,
        fileName: attachment.fileName,
        description: clean(attachment.description),
        isPrivate: section.isPrivate || item.isPrivate || attachment.isPrivate,
      });
    } else {
      const attachDoc = await PDFDocument.load(fileBuffer);
      const attachPages = await mergedDoc.copyPages(
        attachDoc,
        attachDoc.getPageIndices(),
      );
      attachPages.forEach((p) => mergedDoc.addPage(p));
    }
    console.log(
      `[packet-profile] merge ${attachment.id} in ${Math.round(performance.now() - s)}ms`,
    );
  } catch (err) {
    console.warn(`[packet] skipping attachment ${attachment.id}:`, err);
  }
}

// Append the rendered agenda pages of `pdfBytes` onto `mergedDoc`, recording
// them so the page-number stamp knows which pages carry the agenda footer.
async function appendAgendaPages(
  mergedDoc: PDFDocument,
  pdfBytes: Uint8Array,
  agendaPages: Set<PDFPage>,
) {
  const doc = await PDFDocument.load(pdfBytes);
  const pages = await mergedDoc.copyPages(doc, doc.getPageIndices());
  pages.forEach((p) => {
    mergedDoc.addPage(p);
    agendaPages.add(p);
  });
}

export async function generateBoardPacket(
  meeting: Meeting,
  districtName: string,
  tenantId: string,
  boardVersion = false,
  logoBytes?: Uint8Array,
  options: GenerateBoardPacketOptions = {},
): Promise<Uint8Array> {
  const layout = options.layout ?? "appended";
  const excluded = options.excludedAttachmentIds ?? new Set<string>();
  // Resolved once and threaded through every helper below, rather than
  // re-resolved per download — this function makes dozens of storage reads for
  // one packet and they all belong to the same district.
  // [packet-profile] temporary: phase timing to locate the bottleneck.
  const tStart = performance.now();

  // Download all stored attachment buffers in parallel before rendering.
  // Separating I/O from the sequential merge loop is the primary speedup.
  const attachmentCache = await prefetchAttachments(meeting, boardVersion, excluded, tenantId);
  const tPrefetched = performance.now();

  const meetingInfo = {
    title: meeting.title,
    type: typeLabels[meeting.type] || meeting.type,
    date: meeting.date,
    time: meeting.time ?? "",
    location: meeting.location ?? "",
    districtName,
  };

  const mergedDoc = await PDFDocument.create();
  const agendaPages = new Set<PDFPage>();

  if (layout === "interleaved") {
    await renderInterleaved(mergedDoc, agendaPages, meeting, meetingInfo, boardVersion, logoBytes, excluded, tenantId, attachmentCache);
  } else {
    await renderAppended(mergedDoc, agendaPages, meeting, meetingInfo, boardVersion, logoBytes, excluded, tenantId, attachmentCache);
  }
  await stampPacketPageNumbers(mergedDoc, agendaPages);
  const tMerged = performance.now();

  // Accessibility metadata: document title, author, language, and a viewer
  // preference so readers show the title (not the filename) in the window bar.
  mergedDoc.setTitle(
    meeting.title
      ? `${meeting.title} — ${boardVersion ? "Board Packet" : "Meeting Packet"}`
      : boardVersion ? "Board Packet" : "Meeting Packet",
  );
  mergedDoc.setAuthor(districtName);
  mergedDoc.setLanguage("en-US");
  mergedDoc.catalog.getOrCreateViewerPreferences().setDisplayDocTitle(true);

  const bytes = await mergedDoc.save();
  const tSaved = performance.now();

  console.log(
    `[packet-profile] files=${attachmentCache.size} prefetch=${Math.round(tPrefetched - tStart)}ms ` +
      `render+merge=${Math.round(tMerged - tPrefetched)}ms save=${Math.round(tSaved - tMerged)}ms ` +
      `total=${Math.round(tSaved - tStart)}ms out=${(bytes.length / 1024 / 1024).toFixed(2)}MB`,
  );

  return bytes;
}

// ── Layout: "appended" ────────────────────────────────────────────────────
// Existing behavior: render the full agenda PDF, then append every
// mergeable attachment's pages at the end.
async function renderAppended(
  mergedDoc: PDFDocument,
  agendaPages: Set<PDFPage>,
  meeting: Meeting,
  meetingInfo: Parameters<typeof createBasicBoardAgenda>[1],
  boardVersion: boolean,
  logoBytes: Uint8Array | undefined,
  excluded: Set<string>,
  tenantId: string,
  cache: Map<string, Buffer>,
) {
  const tocSections = buildAgendaSections(meeting.sections, boardVersion, excluded);
  const tocBytes = await createBasicBoardAgenda(tocSections, meetingInfo, logoBytes, { pageNumbers: false });
  await appendAgendaPages(mergedDoc, tocBytes, agendaPages);

  for (const section of meeting.sections) {
    if (section.isPrivate && !boardVersion) continue;
    for (const item of section.items) {
      for (const attachment of item.attachments) {
        if (!isVisible(section, item, attachment, boardVersion, excluded)) continue;
        if (!isMergeable(attachment)) continue;
        await mergeAttachment(mergedDoc, section, item, attachment, boardVersion, tenantId, cache);
      }
    }
  }
}

// ── Layout: "interleaved" ─────────────────────────────────────────────────
// Walk the agenda and split it into "chunks" at each item that has at
// least one mergeable attachment. Each chunk is rendered as its own PDF
// document; the boundary item gets an "Attachments included on following
// page" footer. Between chunks, the boundary item's attachment PDFs are
// merged in.
//
// Items with no mergeable attachments flow continuously inside a chunk
// (no forced page break). Section titles only render in the chunk where
// the section first appears so continuation chunks pick up mid-section
// without repeating the heading.
async function renderInterleaved(
  mergedDoc: PDFDocument,
  agendaPages: Set<PDFPage>,
  meeting: Meeting,
  meetingInfo: Parameters<typeof createBoardAgendaChunk>[1],
  boardVersion: boolean,
  logoBytes: Uint8Array | undefined,
  excluded: Set<string>,
  tenantId: string,
  cache: Map<string, Buffer>,
) {
  type ChunkAttachment = { item: AgendaItem; attachment: Attachment };

  type SplitItem = {
    section: Section;
    // null for a section that contributes no items (private section in the
    // public version) — used only to carry the section's title/motion/
    // description into the chunk that renders it.
    item: AgendaItem | null;
    mergeableAttachments: ChunkAttachment[];
    isBoundary: boolean;
  };

  // First pass: flatten items in order with metadata. An item is a
  // boundary if it has ≥1 visible mergeable attachment. Private ("Closed
  // Session") sections flatten their item titles just like open ones when
  // boardVersion is true — board members see the closed-session listing.
  // In the public version, private sections contribute no items (mirrors
  // buildAgendaSections), but still need a title-only stub entry so the
  // section heading renders in the right place.
  const flat: SplitItem[] = [];
  for (const section of meeting.sections) {
    const visibleItems = section.isPrivate && !boardVersion ? [] : section.items;
    if (visibleItems.length === 0) {
      flat.push({ section, item: null, mergeableAttachments: [], isBoundary: false });
      continue;
    }
    for (const item of visibleItems) {
      const mergeable: ChunkAttachment[] = item.attachments
        .filter((a) => isVisible(section, item, a, boardVersion, excluded) && isMergeable(a))
        .map((attachment) => ({ item, attachment }));
      flat.push({
        section,
        item,
        mergeableAttachments: mergeable,
        isBoundary: mergeable.length > 0,
      });
    }
  }

  // Second pass: group flat into chunks. Each chunk ends at a boundary
  // item (inclusive); the trailing chunk after the last boundary holds
  // any remaining items (or is empty).
  type Chunk = {
    entries: SplitItem[];
    boundaryAttachments: ChunkAttachment[]; // attachments to merge after this chunk
  };
  const chunks: Chunk[] = [];
  let current: SplitItem[] = [];
  for (const entry of flat) {
    current.push(entry);
    if (entry.isBoundary) {
      chunks.push({ entries: current, boundaryAttachments: entry.mergeableAttachments });
      current = [];
    }
  }
  if (current.length > 0) {
    chunks.push({ entries: current, boundaryAttachments: [] });
  }

  // Track which sections have already had their title rendered so
  // continuation chunks know to suppress it.
  const titledSectionIds = new Set<string>();

  for (let ci = 0; ci < chunks.length; ci++) {
    const chunk = chunks[ci];

    // Group chunk entries by section, preserving order. Each section in
    // the chunk renders showTitle=false if we've already shown it.
    const chunkSections: BoardAgendaChunkSection[] = [];
    let lastSectionId: string | null = null;
    for (const entry of chunk.entries) {
      const section = entry.section;
      if (section.id !== lastSectionId) {
        const showTitle = !titledSectionIds.has(section.id);
        titledSectionIds.add(section.id);
        chunkSections.push({
          title: section.title,
          isPrivate: section.isPrivate,
          motion: showTitle && boardVersion ? rawHtml(section.motion) : undefined,
          description: showTitle && boardVersion ? rawHtml(section.description) : undefined,
          showTitle,
          items: [],
        });
        lastSectionId = section.id;
      }
      // Title-only stub for an empty/private section — no item to render.
      if (!entry.item) continue;
      const visibleAttachments = entry.item.attachments.filter(
        (a) => isVisible(section, entry.item!, a, boardVersion, excluded),
      );
      const isLastEntry = entry === chunk.entries[chunk.entries.length - 1];
      const showAttachmentsFollow = isLastEntry && chunk.boundaryAttachments.length > 0;
      const chunkItem: BoardAgendaChunkItem = {
        title: entry.item.title,
        status: entry.item.status,
        attachmentCount: visibleAttachments.length,
        description: boardVersion ? rawHtml(entry.item.description) : undefined,
        recommendedAction: boardVersion ? stripBoilerplateMotion(clean(entry.item.recommendedAction)) : undefined,
        attachments: boardVersion
          ? visibleAttachments.map((a) => ({
              fileName: a.fileName,
              description: clean(a.description),
            }))
          : undefined,
        showAttachmentsFollow,
      };
      chunkSections[chunkSections.length - 1].items.push(chunkItem);
    }

    const chunkBytes = await createBoardAgendaChunk(chunkSections, meetingInfo, {
      showHeader: ci === 0,
      logoBytes,
    });
    await appendAgendaPages(mergedDoc, chunkBytes, agendaPages);

    // Merge this chunk's boundary attachments before the next chunk.
    if (chunk.boundaryAttachments.length > 0) {
      const boundaryEntry = chunk.entries[chunk.entries.length - 1];
      for (const { item, attachment } of chunk.boundaryAttachments) {
        await mergeAttachment(
          mergedDoc,
          boundaryEntry.section,
          item,
          attachment,
          boardVersion,
          tenantId,
          cache,
        );
      }
    }
  }
}
