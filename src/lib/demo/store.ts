"use client";

import type {
  Meeting,
  Section,
  AgendaItem,
  Attachment,
  CreateMeeting,
  UpdateMeeting,
  CreateSection,
  UpdateSection,
  CreateAgendaItem,
  UpdateAgendaItem,
  CreateAttachment,
  UpdateAttachment,
} from "@/lib/types";
import {
  DEMO_SCHEMA_VERSION,
  DEMO_STORAGE_KEY,
} from "./constants";
import { buildDemoMeetings } from "./seed";

/**
 * The demo's whole database: a few meetings held in a module-level variable and
 * mirrored into localStorage so a refresh doesn't lose the visitor's work.
 *
 * It never leaves the browser. There is no network write anywhere in this file
 * and nothing here is ever sent to a server — which is the claim the demo page
 * makes to the visitor, so keep it true.
 */

export interface DemoState {
  version: number;
  meetings: Meeting[];
  /**
   * Guided tours this visitor has finished or dismissed. The product records
   * these per user in the tenant DB; the demo has no user, so without this
   * every remount of the editor (back from an item, say) replayed its tour.
   * Optional so a copy saved before it existed still loads. Start over clears
   * it, which is the one time a visitor should see the tours again.
   */
  toursCompleted?: string[];
}

type Listener = () => void;

const listeners = new Set<Listener>();
let state: DemoState | null = null;

function freshState(): DemoState {
  return { version: DEMO_SCHEMA_VERSION, meetings: buildDemoMeetings() };
}

/**
 * A stored agenda from an older build is discarded, not migrated. Rendering the
 * real editor against a payload it no longer understands is the one failure
 * that would read as "this product is broken" rather than "this demo reset".
 */
function readStored(): DemoState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(DEMO_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DemoState;
    if (parsed?.version !== DEMO_SCHEMA_VERSION) return null;
    if (!Array.isArray(parsed.meetings) || parsed.meetings.length === 0) return null;
    return parsed;
  } catch {
    // Private mode, disabled site data, corrupt JSON — all mean "start fresh".
    return null;
  }
}

function persist() {
  if (typeof window === "undefined" || !state) return;
  try {
    window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Quota or blocked storage. The in-memory copy still works for this tab;
    // the visitor loses their work on refresh and that is the whole cost.
  }
}

export function getDemoState(): DemoState {
  if (!state) state = readStored() ?? freshState();
  return state;
}

/** Replaces the visitor's working copy with a clean seed. */
export function resetDemoState(): DemoState {
  state = freshState();
  persist();
  listeners.forEach((fn) => fn());
  return state;
}

/** Test seam — lets a test start from a known state without touching storage. */
export function setDemoState(next: DemoState) {
  state = next;
}

export function subscribeToDemoState(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function isDemoTourCompleted(tourId: string): boolean {
  return getDemoState().toursCompleted?.includes(tourId) ?? false;
}

export function markDemoTourCompleted(tourId: string): void {
  mutate((s) => {
    const done = s.toursCompleted ?? [];
    if (!done.includes(tourId)) s.toursCompleted = [...done, tourId];
  });
}

function mutate<T>(fn: (s: DemoState) => T): T {
  const s = getDemoState();
  const result = fn(s);
  persist();
  return result;
}

/* ------------------------------------------------------------------ */
/*  Ids                                                                */
/* ------------------------------------------------------------------ */

let idCounter = 0;

export function demoId(prefix: string): string {
  idCounter += 1;
  const rand =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rand}-${idCounter}`;
}

const now = () => new Date().toISOString();

/* ------------------------------------------------------------------ */
/*  Lookups                                                            */
/* ------------------------------------------------------------------ */

export class DemoNotFound extends Error {}

export function findMeeting(id: string): Meeting {
  const meeting = getDemoState().meetings.find((m) => m.id === id);
  if (!meeting) throw new DemoNotFound("Meeting not found");
  return meeting;
}

export function findSection(meetingId: string, sectionId: string): Section {
  const s = findMeeting(meetingId).sections.find((x) => x.id === sectionId);
  if (!s) throw new DemoNotFound("Section not found");
  return s;
}

export function findItem(
  meetingId: string,
  sectionId: string,
  itemId: string,
): AgendaItem {
  const i = findSection(meetingId, sectionId).items.find((x) => x.id === itemId);
  if (!i) throw new DemoNotFound("Item not found");
  return i;
}

/** The item plus its section, found anywhere in the meeting — the item editor
 *  addresses items by meeting and item id, without the section. */
export function findItemAnywhere(
  meetingId: string,
  itemId: string,
): { section: Section; item: AgendaItem } {
  for (const section of findMeeting(meetingId).sections) {
    const item = section.items.find((x) => x.id === itemId);
    if (item) return { section, item };
  }
  throw new DemoNotFound("Item not found");
}

/** An attachment anywhere in the demo store — file/summary routes address
 *  attachments by id alone, the way `/api/attachments/:id/file` does. */
export function findAttachmentAnywhere(attachmentId: string): Attachment {
  for (const meeting of getDemoState().meetings) {
    for (const section of meeting.sections) {
      for (const item of section.items) {
        const attachment = item.attachments.find((a) => a.id === attachmentId);
        if (attachment) return attachment;
      }
    }
  }
  throw new DemoNotFound("Attachment not found");
}

/** Sections and items in the canonical sortOrder the real queries apply. */
export function sortedMeeting(meeting: Meeting): Meeting {
  return {
    ...meeting,
    sections: [...meeting.sections]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((s) => ({
        ...s,
        items: [...s.items].sort((a, b) => a.sortOrder - b.sortOrder),
      })),
  };
}

/* ------------------------------------------------------------------ */
/*  Meetings                                                           */
/* ------------------------------------------------------------------ */

export function createMeeting(data: CreateMeeting): Meeting {
  return mutate((s) => {
    const meeting: Meeting = {
      id: demoId("demo-meeting"),
      title: data.title,
      type: data.type,
      date: data.date,
      time: data.time,
      location: data.location,
      status: data.status ?? "DRAFT",
      sections: [],
      aiSummaryVisibleToBoard: false,
      podcastAudioDriveId: null,
      podcastAudioVisibleToBoard: false,
      phoneBriefingVisibleToBoard: true,
      createdAt: now(),
      updatedAt: now(),
    };
    s.meetings.push(meeting);
    return meeting;
  });
}

export function updateMeeting(id: string, data: UpdateMeeting): Meeting {
  return mutate(() => {
    const meeting = findMeeting(id);
    Object.assign(meeting, data, { updatedAt: now() });
    return meeting;
  });
}

export function deleteMeeting(id: string): Meeting {
  return mutate((s) => {
    const meeting = findMeeting(id);
    s.meetings = s.meetings.filter((m) => m.id !== id);
    return meeting;
  });
}

export function cloneMeeting(sourceId: string, data: CreateMeeting): Meeting {
  const source = sortedMeeting(findMeeting(sourceId));
  const clone = createMeeting(data);
  return mutate(() => {
    clone.sections = source.sections.map((section, si) => {
      const sectionId = demoId("demo-section");
      return {
        ...section,
        id: sectionId,
        meetingId: clone.id,
        sortOrder: si + 1,
        items: section.items.map((item, ii) => ({
          ...item,
          id: demoId("demo-item"),
          sectionId,
          sortOrder: ii + 1,
          // A clone carries the agenda's structure, not last month's files.
          attachments: [],
          aiSummary: null,
          aiSummaryAt: null,
        })),
      };
    });
    return clone;
  });
}

/* ------------------------------------------------------------------ */
/*  Sections                                                           */
/* ------------------------------------------------------------------ */

export function createSection(meetingId: string, data: CreateSection): Section {
  return mutate(() => {
    const meeting = findMeeting(meetingId);
    const section: Section = {
      id: demoId("demo-section"),
      meetingId,
      title: data.title,
      description: data.description ?? null,
      motion: data.motion ?? null,
      motionIsReady: data.motionIsReady ?? false,
      descriptionIsPrivate: data.descriptionIsPrivate ?? false,
      descriptionIsReady: data.descriptionIsReady ?? false,
      sortOrder:
        data.sortOrder ??
        Math.max(0, ...meeting.sections.map((s) => s.sortOrder)) + 1,
      isPrivate: data.isPrivate ?? false,
      motionSortOrder: data.motionSortOrder ?? 0,
      items: [],
      createdAt: now(),
      updatedAt: now(),
    };
    meeting.sections.push(section);
    return section;
  });
}

export function updateSection(
  meetingId: string,
  sectionId: string,
  data: UpdateSection,
): Section {
  return mutate(() => {
    const section = findSection(meetingId, sectionId);
    Object.assign(section, data, { updatedAt: now() });
    // Making a section private takes its items with it — the same rule
    // src/lib/permissions.ts applies when filtering an agenda for a viewer.
    if (data.isPrivate === true) {
      section.items.forEach((i) => {
        i.isPrivate = true;
      });
    }
    return section;
  });
}

export function deleteSection(meetingId: string, sectionId: string): Section {
  return mutate(() => {
    const meeting = findMeeting(meetingId);
    const section = findSection(meetingId, sectionId);
    meeting.sections = meeting.sections.filter((s) => s.id !== sectionId);
    return section;
  });
}

export function reorderSections(
  meetingId: string,
  order: {
    id: string;
    sortOrder: number;
    title?: string;
    items?: { id: string; sortOrder?: number; title?: string }[];
  }[],
): void {
  mutate(() => {
    const meeting = findMeeting(meetingId);
    for (const { id, sortOrder, title, items } of order) {
      const section = meeting.sections.find((s) => s.id === id);
      if (!section) continue;
      section.sortOrder = sortOrder;
      // The renumbered titles travel with the order, so the demo agenda
      // renumbers on a drag exactly as the real one does.
      if (title !== undefined) section.title = title;
      for (const entry of items ?? []) {
        const item = section.items.find((i) => i.id === entry.id);
        if (!item) continue;
        if (entry.title !== undefined) item.title = entry.title;
        if (entry.sortOrder !== undefined) item.sortOrder = entry.sortOrder;
      }
    }
  });
}

/* ------------------------------------------------------------------ */
/*  Items                                                              */
/* ------------------------------------------------------------------ */

export function createItem(
  meetingId: string,
  sectionId: string,
  data: CreateAgendaItem,
): AgendaItem {
  return mutate(() => {
    const section = findSection(meetingId, sectionId);
    const item: AgendaItem = {
      id: demoId("demo-item"),
      sectionId,
      title: data.title,
      description: data.description ?? "",
      recommendedAction: data.recommendedAction ?? "",
      recommendedActionType: data.recommendedActionType ?? "MOTION",
      sortOrder:
        data.sortOrder ??
        Math.max(0, ...section.items.map((i) => i.sortOrder)) + 1,
      status: data.status ?? "DRAFT",
      // Omitted privacy inherits the section's, matching the real create route.
      isPrivate: data.isPrivate ?? section.isPrivate,
      createdBy: "demo-user",
      attachments: [],
      aiSummary: null,
      aiSummaryAt: null,
      createdAt: now(),
      updatedAt: now(),
    };
    section.items.push(item);
    return item;
  });
}

export function updateItem(
  meetingId: string,
  sectionId: string,
  itemId: string,
  data: UpdateAgendaItem,
): AgendaItem {
  return mutate(() => {
    const meeting = findMeeting(meetingId);
    const section = findSection(meetingId, sectionId);
    const item = findItem(meetingId, sectionId, itemId);
    Object.assign(item, data, { updatedAt: now() });
    // A move between sections: the editor PUTs the new sectionId.
    if (data.sectionId && data.sectionId !== sectionId) {
      const target = meeting.sections.find((s) => s.id === data.sectionId);
      if (!target) throw new DemoNotFound("Section not found");
      section.items = section.items.filter((i) => i.id !== itemId);
      item.sectionId = target.id;
      target.items.push(item);
    }
    return item;
  });
}

export function deleteItem(
  meetingId: string,
  sectionId: string,
  itemId: string,
): AgendaItem {
  return mutate(() => {
    const section = findSection(meetingId, sectionId);
    const item = findItem(meetingId, sectionId, itemId);
    section.items = section.items.filter((i) => i.id !== itemId);
    return item;
  });
}

export function copyItem(
  meetingId: string,
  sectionId: string,
  itemId: string,
  targetSectionId: string,
): { item: AgendaItem; meeting: Meeting } {
  return mutate(() => {
    const source = findItem(meetingId, sectionId, itemId);
    // The real route can copy into another meeting's section, so resolve the
    // target across every meeting rather than inside this one.
    const state = getDemoState();
    const target = state.meetings
      .flatMap((m) => m.sections.map((s) => ({ meeting: m, section: s })))
      .find((x) => x.section.id === targetSectionId);
    if (!target) throw new DemoNotFound("Section not found");
    const copy: AgendaItem = {
      ...structuredCloneish(source),
      id: demoId("demo-item"),
      sectionId: target.section.id,
      sortOrder:
        Math.max(0, ...target.section.items.map((i) => i.sortOrder)) + 1,
      createdAt: now(),
      updatedAt: now(),
    };
    target.section.items.push(copy);
    return { item: copy, meeting: target.meeting };
  });
}

/* ------------------------------------------------------------------ */
/*  Attachments                                                        */
/* ------------------------------------------------------------------ */

export function createAttachment(
  meetingId: string,
  sectionId: string,
  itemId: string,
  data: CreateAttachment,
): Attachment {
  return mutate(() => {
    const section = findSection(meetingId, sectionId);
    const item = findItem(meetingId, sectionId, itemId);
    const attachment: Attachment = {
      id: demoId("demo-attachment"),
      agendaItemId: itemId,
      fileName: data.fileName,
      description: data.description,
      driveFileId: data.driveFileId ?? null,
      storageKey: data.storageKey ?? null,
      storageProvider: data.storageProvider ?? null,
      mimeType: data.mimeType,
      fileSize: data.fileSize,
      sortOrder:
        data.sortOrder ??
        Math.max(0, ...item.attachments.map((a) => a.sortOrder)) + 1,
      isPrivate: data.isPrivate ?? section.isPrivate,
      url: data.url,
      htmlContent: data.htmlContent ?? null,
      aiSummary: null,
      aiSummaryAt: null,
      createdAt: now(),
      updatedAt: now(),
    };
    item.attachments.push(attachment);
    return attachment;
  });
}

export function updateAttachment(
  meetingId: string,
  sectionId: string,
  itemId: string,
  attachmentId: string,
  data: UpdateAttachment,
): Attachment {
  return mutate(() => {
    const item = findItem(meetingId, sectionId, itemId);
    const attachment = item.attachments.find((a) => a.id === attachmentId);
    if (!attachment) throw new DemoNotFound("Attachment not found");
    Object.assign(attachment, data, { updatedAt: now() });
    return attachment;
  });
}

export function deleteAttachment(
  meetingId: string,
  sectionId: string,
  itemId: string,
  attachmentId: string,
): Attachment {
  return mutate(() => {
    const item = findItem(meetingId, sectionId, itemId);
    const attachment = item.attachments.find((a) => a.id === attachmentId);
    if (!attachment) throw new DemoNotFound("Attachment not found");
    item.attachments = item.attachments.filter((a) => a.id !== attachmentId);
    return attachment;
  });
}

/** structuredClone isn't available in every target this bundles for. */
function structuredCloneish<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
