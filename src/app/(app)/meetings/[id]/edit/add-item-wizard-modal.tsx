"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, EyeOff, Loader2, Save, Check, Lock, LockOpen, Trash2, X } from "lucide-react";
import { Dialog, DialogContent, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createApi } from "@/lib/api-client";
import { saveFailureMessage } from "@/lib/save-failure";
import { archiveModeForMeeting, usePublicConfig } from "@/lib/public-config";
import { useRole } from "@/lib/role-context";
import { toAlpha } from "@/lib/agenda-titles";
import FileUpload from "@/components/file-upload";
import DrivePickerUpload from "@/components/drive-picker-upload";
import LinkAttachmentInput from "@/components/link-attachment-input";
import HtmlPasteInput from "@/components/html-paste-input";
import { FileTypeBadge } from "@/components/file-type-badge";
import DescriptionEditor from "@/components/description-editor";
import {
  TOOLBAR_BTN_CLASS,
  TOOLBAR_RADIUS_LG,
  TOOLBAR_TILE_BACKGROUND,
} from "@/components/tiptap-toolbar";
// The one Review Attachment dialog — the item editor's — so upload review
// (early open, first-page preview, the preparing checklist, the privacy
// check) cannot drift between the two places a file is added.
import AttachmentConfirmModal from "../items/[itemId]/modals/attachment-confirm-modal";
import { RECOMMENDED_ACTION_TYPES } from "@/lib/types";
import type { Section, AgendaItem, Attachment, RecommendedActionType } from "@/lib/types";

/** Same quiet field label the item editor puts in its attached field headers. */
function FieldLabel({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "private" }) {
  return (
    <span
      className="block text-[1rem] font-normal"
      style={{ color: tone === "private" ? "var(--private)" : "var(--text-muted)" }}
    >
      {children}
    </span>
  );
}

interface AddItemWizardModalProps {
  meetingId: string;
  sections: Section[];
  tenantSlug: string | null;
  canMarkReady: boolean;
  /** Whether the user may mark the item private — gates the Private item pill. */
  canMarkPrivate: boolean;
  /**
   * Whether the board-only note field is offered. Gated on private content,
   * not AI Summary Maker — the item editor always renders the same field.
   */
  canWritePrivateNote: boolean;
  defaultSectionId?: string;
  onClose: () => void;
  onItemCreated: (item: AgendaItem, sectionId: string) => void;
}

type Step = 1 | 2 | 3;

/** TipTap emits `<p></p>` for an untouched editor — that is not a note. */
const hasText = (value: string) =>
  value.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim().length > 0;

/**
 * The steps are the item's three audiences, not three kinds of field: what
 * the item IS, what the public gets, and what only the board gets. That is
 * the split the item edit page already draws with its own washes, and it is
 * what lets a step declare a file's privacy instead of asking per file.
 */
const STEPS = [
  { id: 1, label: "Item", tone: "default" },
  { id: 2, label: "Public content", tone: "default" },
  { id: 3, label: "Private content", tone: "private" },
] as const;

export default function AddItemWizardModal({
  meetingId,
  sections,
  tenantSlug,
  canMarkReady,
  canMarkPrivate,
  canWritePrivateNote,
  defaultSectionId,
  onClose,
  onItemCreated,
}: AddItemWizardModalProps) {
  const api = createApi(tenantSlug);
  const publicConfig = usePublicConfig(tenantSlug ? `/${tenantSlug}` : "");
  const { plan } = useRole();

  const initialSectionId = defaultSectionId ?? "";
  const [step, setStep] = useState<Step>(1);
  const [title, setTitle] = useState("");
  const [selectedSectionId, setSelectedSectionId] = useState(initialSectionId);
  // Empty means no recommended action — there is no separate on/off flag.
  const [recommendedAction, setRecommendedAction] = useState("");
  const [recommendedActionType, setRecommendedActionType] = useState<RecommendedActionType>("MOTION");
  // Two lines when empty, growing with what is typed — the item editor's
  // Recommended Action does the same. Re-measured on the step too, because the
  // field only exists on step 3 and remounts with its text on every visit.
  const recommendedActionRef = useRef<HTMLTextAreaElement>(null);
  const [description, setDescription] = useState("");
  // Whether the whole item is board-only. The public agenda still lists its
  // title and drops everything under it — see agenda-model.ts, which blanks
  // the item rather than removing it.
  const [isPrivate, setIsPrivate] = useState(false);
  // The board-only note. Stored in `aiSummary` — the same field the item
  // editor and the composer write.
  const [privateNote, setPrivateNote] = useState("");
  const [createdItem, setCreatedItem] = useState<AgendaItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Which button started the save in flight, so only that one shows the
  // spinner. The ref refuses a second click in the same tick (state would not
  // have re-rendered yet): a double-click on Save as Draft used to create the
  // item twice.
  const [pendingAction, setPendingAction] = useState<"close" | "draft" | "ready" | "next" | null>(null);
  const saving = pendingAction !== null;
  const saveInFlight = useRef(false);
  const beginSave = (action: "close" | "draft" | "ready" | "next") => {
    if (saveInFlight.current) return false;
    saveInFlight.current = true;
    setPendingAction(action);
    setError(null);
    return true;
  };
  const endSave = () => {
    saveInFlight.current = false;
    setPendingAction(null);
  };
  // The Google Picker is Google's own widget, appended straight to <body>,
  // outside this Dialog. While it is open the Dialog ignores outside
  // interactions (see the guards on DialogContent). See the matching comment
  // on DrivePickerUpload's onPickerOpenChange prop.
  const [drivePickerOpen, setDrivePickerOpen] = useState(false);
  // The Picker reports "closed" the instant it is picked/cancelled, but Radix's
  // outside-interaction events for that same close (focus dropping to <body>,
  // the follow-up upload/consent modals taking focus) land a moment later. Drop
  // the guard after a grace period, not immediately, or the wizard dismisses
  // itself (saving and closing) the moment the Picker goes away.
  const pickerCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handlePickerOpenChange = useCallback((open: boolean) => {
    if (pickerCloseTimer.current) clearTimeout(pickerCloseTimer.current);
    if (open) {
      setDrivePickerOpen(true);
    } else {
      pickerCloseTimer.current = setTimeout(() => setDrivePickerOpen(false), 1000);
    }
  }, []);
  useEffect(() => () => {
    if (pickerCloseTimer.current) clearTimeout(pickerCloseTimer.current);
  }, []);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<{
    id: string;
    fileName: string;
    description?: string;
    mimeType: string;
    fileSize: number;
    driveFileId: string | null;
    storageKey?: string | null;
    storageProvider?: string | null;
    url?: string;
    originalFileName: string;
    piiCounts?: Record<string, number>;
    isPrivate?: boolean;
    aiConsent?: boolean;
    /** The picked file, kept for the dialog's first-page preview. */
    file?: File;
  }[]>([]);
  // Files picked and still uploading / being described: the Review dialog
  // opens on the first, before the server is done (same as the item editor).
  const [processingFiles, setProcessingFiles] = useState<{ file: File; progress: number; aiDescribes: boolean }[]>([]);
  // Cancelled before the server finished: deleted the moment it reports in.
  const cancelledUploads = useRef(new Set<File>());
  const [pendingEdit, setPendingEdit] = useState({ fileName: "", description: "", isPrivate: true });

  useEffect(() => {
    const el = recommendedActionRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [recommendedAction, step]);

  const selectedSection = sections.find((s) => s.id === selectedSectionId);
  const sectionIsPrivate = selectedSection?.isPrivate === true;
  // A private section takes its items with it, and the server refuses to make
  // an item in one public. So the item is private whenever its section is,
  // whatever the switch last said — sending the switch's `false` used to
  // create a public item in a private section and then 403 every later save,
  // with the description still unsaved.
  const itemIsPrivate = sectionIsPrivate || isPrivate;

  // --- helpers ---

  const validate = (): string | null => {
    if (!title.trim()) return "Please enter a title for this agenda item.";
    if (!selectedSectionId) return "Please select a section.";
    return null;
  };

  const createItem = async (status: "DRAFT" | "READY_TO_PUBLISH" = "DRAFT"): Promise<AgendaItem | null> => {
    const validationError = validate();
    if (validationError) { setError(validationError); return null; }

    if (createdItem) {
      // Already created — just update
      const updated = await api.items.update(meetingId, selectedSectionId, createdItem.id, {
        // The title as it is now: going Back and renaming the item must stick.
        // The server keeps only the name half and re-letters it.
        title: title.trim(),
        recommendedAction: recommendedAction.trim(),
        recommendedActionType,
        description: description.trim(),
        ...(canWritePrivateNote ? { aiSummary: hasText(privateNote) ? privateNote : null } : {}),
        isPrivate: itemIsPrivate,
        status,
      });
      return updated;
    }

    const section = sections.find((s) => s.id === selectedSectionId);
    if (!section) return null;
    const alpha = toAlpha(section.items.length);
    const finalTitle = `${alpha}. ${title.trim() || "New Item"}`;

    const newItem = await api.items.create(meetingId, selectedSectionId, {
      sectionId: selectedSectionId,
      title: finalTitle,
      description: description.trim(),
      recommendedAction: recommendedAction.trim(),
      recommendedActionType,
      ...(canWritePrivateNote && hasText(privateNote) ? { aiSummary: privateNote } : {}),
      sortOrder: section.items.length + 1,
      status,
      isPrivate: itemIsPrivate,
      createdBy: "",
    });
    return newItem;
  };

  const closeWithItem = (item: AgendaItem) => {
    onItemCreated({ ...item, attachments }, selectedSectionId);
    onClose();
  };

  /**
   * The X (and Esc / a click outside). Once the item exists on the server the
   * fields typed since the last step advance are saved before closing, so
   * leaving is not a way to lose them; the status is left alone. Before that
   * nothing has been saved and nothing is forced — the wizard just closes.
   * A failed save keeps the modal open with the reason instead of dropping the
   * text.
   */
  const handleClose = async () => {
    if (saving) return;
    if (!createdItem) {
      onClose();
      return;
    }
    if (!beginSave("close")) return;
    try {
      const updated = await api.items.update(meetingId, selectedSectionId, createdItem.id, {
        ...(title.trim() ? { title: title.trim() } : {}),
        recommendedAction: recommendedAction.trim(),
        recommendedActionType,
        description: description.trim(),
        ...(canWritePrivateNote ? { aiSummary: hasText(privateNote) ? privateNote : null } : {}),
        isPrivate: itemIsPrivate,
      });
      closeWithItem(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save your changes.");
    } finally {
      endSave();
    }
  };

  const handleSaveAsDraft = async () => {
    if (!beginSave("draft")) return;
    try {
      const item = await createItem("DRAFT");
      if (!item) return;
      closeWithItem(item);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save item.");
    } finally {
      endSave();
    }
  };

  const handleSubmitAsReady = async () => {
    if (!beginSave("ready")) return;
    try {
      const item = await createItem("READY_TO_PUBLISH");
      if (!item) return;
      closeWithItem(item);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save item.");
    } finally {
      endSave();
    }
  };

  const handleNextStep = async () => {
    if (step === 1) {
      const validationError = validate();
      if (validationError) { setError(validationError); return; }
      if (!beginSave("next")) return;
      try {
        if (!createdItem) {
          const item = await createItem("DRAFT");
          if (!item) return;
          setCreatedItem(item);
        }
        setStep(2);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to create item.");
      } finally {
        endSave();
      }
    } else if (step === 2) {
      // Save description progress then advance to attachments. A failure stays
      // here with the reason: the text is still in the editor, and Next retries.
      if (createdItem && description.trim()) {
        if (!beginSave("next")) return;
        let saved = true;
        try {
          const updated = await api.items.update(meetingId, selectedSectionId, createdItem.id, {
            description: description.trim(),
          });
          setCreatedItem(updated);
        } catch (e) {
          saved = false;
          setError(`Your description wasn't saved. ${saveFailureMessage(e)}`);
        } finally {
          endSave();
        }
        if (!saved) return;
      }
      setStep(3);
    }
  };

  const handleBack = () => {
    setError(null);
    if (step === 1) {
      // If item was already created on the server, surface it before closing
      if (createdItem) closeWithItem(createdItem);
      else onClose();
    } else {
      setStep((s) => (s - 1) as Step);
    }
  };

  // Which step a file belongs to IS its privacy, so the two lists are derived
  // rather than tracked — moving a file between steps is the same isPrivate
  // write the old per-tile toggle made.
  const publicAttachments = attachments.filter((a) => !a.isPrivate);
  const privateAttachments = attachments.filter((a) => a.isPrivate);

  // Undefined while the config read is in flight, so the notice below stays
  // off rather than flashing on for a district that does publish.
  // Attachments are public only under the full portal; "pdf" shows the agenda
  // PDF, which lists an attachment count and nothing else.
  const archiveMode = archiveModeForMeeting(publicConfig, plan, meetingId);
  const hideFromPublic = archiveMode !== undefined && archiveMode !== "full";

  /**
   * Why nothing on step 2 will reach the public agenda, most specific cause
   * first. A private section takes its items with it, so it outranks the
   * item's own flag. The district setting comes last and is drawn quietly
   * rather than as an alert: the archive defaults to hidden (a district opts
   * IN to publishing — see features.ts), so for most districts it is always
   * true, and an always-on alert is one nobody reads.
   */
  const suppressedBy: "section" | "item" | "district" | null = sectionIsPrivate
    ? "section"
    : isPrivate
      ? "item"
      : hideFromPublic
        ? "district"
        : null;

  /**
   * The four one-word upload buttons. `toPrivate` is the step's own answer to
   * the privacy question, so a file lands in the right list without anyone
   * having to notice a checkbox — the Review Attachment dialog's toggle stays
   * only as an escape hatch for a file added on the wrong step.
   *
   * They share the full width in equal cells — the buttons used to shrink-wrap
   * their own labels. Two columns on a phone, where four would clip.
   */
  const uploadRow = (toPrivate: boolean) =>
    createdItem && (
      <div className="grid grid-cols-2 gap-2 sm:auto-cols-fr sm:grid-flow-col">
        <FileUpload
          variant="button"
          fullWidth
          meetingId={meetingId}
          sectionId={selectedSectionId}
          itemId={createdItem.id}
          sectionIsPrivate={sectionIsPrivate}
          itemIsPrivate={createdItem.isPrivate === true}
          defaultPrivate={toPrivate}
          reviewWhileProcessing={uploadReview}
          onUploadComplete={(attachment, originalFileName, file) => {
            showAttachmentConfirmation(
              { id: attachment.id, fileName: attachment.fileName, description: attachment.description ?? undefined, mimeType: attachment.mimeType, fileSize: attachment.fileSize, driveFileId: attachment.driveFileId ?? null, storageKey: attachment.storageKey ?? null, storageProvider: attachment.storageProvider ?? null, url: attachment.url, piiCounts: attachment.piiCounts, isPrivate: attachment.isPrivate, aiConsent: attachment.aiConsent },
              originalFileName,
              toPrivate,
              file
            );
          }}
        />
        <DrivePickerUpload
          variant="button"
          fullWidth
          meetingId={meetingId}
          sectionId={selectedSectionId}
          itemId={createdItem.id}
          sectionIsPrivate={sectionIsPrivate}
          itemIsPrivate={createdItem.isPrivate === true}
          defaultPrivate={toPrivate}
          onPickerOpenChange={handlePickerOpenChange}
          onUploadComplete={(attachment, originalFileName) => {
            showAttachmentConfirmation(
              { id: attachment.id, fileName: attachment.fileName, description: attachment.description ?? undefined, mimeType: attachment.mimeType, fileSize: attachment.fileSize, driveFileId: attachment.driveFileId ?? null, storageKey: attachment.storageKey ?? null, storageProvider: attachment.storageProvider ?? null, url: attachment.url, piiCounts: attachment.piiCounts, isPrivate: attachment.isPrivate, aiConsent: attachment.aiConsent },
              originalFileName,
              toPrivate
            );
          }}
        />
        <LinkAttachmentInput
          variant="button"
          fullWidth
          meetingId={meetingId}
          sectionId={selectedSectionId}
          itemId={createdItem.id}
          sortOrder={attachments.length}
          defaultPrivate={toPrivate}
          onLinkAdded={(attachment) => setAttachments((prev) => [...prev, attachment])}
        />
        <HtmlPasteInput
          variant="button"
          fullWidth
          meetingId={meetingId}
          sectionId={selectedSectionId}
          itemId={createdItem.id}
          sortOrder={attachments.length}
          defaultPrivate={toPrivate}
          onPasteAdded={(attachment) => setAttachments((prev) => [...prev, attachment])}
        />
      </div>
    );

  // Per-attachment writes (change privacy, remove). Each waited for the server
  // with no sign of it and no handler for a failure, so a failed one was an
  // unhandled rejection and a second click sent the request twice. The ref
  // refuses a second click in the same tick; the state dims the row's buttons.
  const attachmentOps = useRef(new Set<string>());
  const [attachmentBusy, setAttachmentBusy] = useState<ReadonlySet<string>>(new Set());
  const [attachmentActionError, setAttachmentActionError] = useState<string | null>(null);

  const runAttachmentOp = async (id: string, failure: string, op: () => Promise<void>) => {
    if (attachmentOps.current.has(id)) return;
    attachmentOps.current.add(id);
    setAttachmentBusy(new Set(attachmentOps.current));
    setAttachmentActionError(null);
    try {
      await op();
    } catch (err) {
      setAttachmentActionError(`${failure} ${saveFailureMessage(err)}`);
    } finally {
      attachmentOps.current.delete(id);
      setAttachmentBusy(new Set(attachmentOps.current));
    }
  };

  const attachmentErrorNotice = attachmentActionError && (
    <p
      role="alert"
      className="mt-4 rounded-lg px-4 py-3 text-sm"
      style={{ background: "var(--danger-bg)", color: "var(--danger)" }}
    >
      {attachmentActionError}
    </p>
  );

  /** One attachment row, named for where the move sends it rather than for
   *  the flag it sets. */
  const attachmentTile = (att: Attachment) =>
    createdItem && (
      <div
        key={att.id}
        className="flex items-center gap-3 px-4 py-3 rounded-xl"
        style={{
          background: att.isPrivate ? "var(--private-bg)" : "hsl(var(--shad-card))",
          border: att.isPrivate ? "1.5px solid var(--private)" : "1px solid hsl(var(--shad-border))",
        }}
      >
        <FileTypeBadge mimeType={att.mimeType} isPrivate={att.isPrivate} />
        <div className="flex-1 min-w-0">
          <p className="font-medium truncate text-sm text-foreground">{att.fileName}</p>
          <p className="text-xs text-muted-foreground">{(att.fileSize / 1024).toFixed(0)} KB</p>
        </div>
        <button
          type="button"
          disabled={attachmentBusy.has(att.id)}
          aria-busy={attachmentBusy.has(att.id) || undefined}
          onClick={() =>
            runAttachmentOp(att.id, "That attachment was not changed.", async () => {
              const updated = await api.attachments.update(meetingId, selectedSectionId, createdItem.id, att.id, { isPrivate: !att.isPrivate });
              setAttachments((prev) => prev.map((a) => a.id === att.id ? { ...a, isPrivate: updated.isPrivate } : a));
            })
          }
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors border shrink-0 disabled:opacity-60"
          style={{
            background: "hsl(var(--shad-card))",
            color: att.isPrivate ? "hsl(var(--shad-muted-fg))" : "var(--private)",
            borderColor: "hsl(var(--shad-border))",
          }}
        >
          {attachmentBusy.has(att.id)
            ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
            : att.isPrivate
              ? <LockOpen className="w-3.5 h-3.5" strokeWidth={2} />
              : <Lock className="w-3.5 h-3.5" strokeWidth={2} />}
          {att.isPrivate ? "Move to public" : "Move to private"}
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          title="Remove attachment"
          loading={attachmentBusy.has(att.id)}
          onClick={() =>
            runAttachmentOp(att.id, `"${att.fileName}" was not removed.`, async () => {
              await api.attachments.delete(meetingId, selectedSectionId, createdItem.id, att.id);
              setAttachments((prev) => prev.filter((a) => a.id !== att.id));
            })
          }
          className="size-8 text-text-light hover:text-destructive"
        >
          <Trash2 className="w-4 h-4" />
        </Button>
      </div>
    );

  const pendingAttachment = pendingAttachments.length > 0 ? pendingAttachments[0] : null;
  const processingHead = pendingAttachment ? null : processingFiles[0] ?? null;
  const pendingTotal = pendingAttachments.length + processingFiles.length;
  const hasMorePending = pendingTotal > 1;

  const uploadReview = {
    onQueued: (files: File[], aiDescribes: boolean) =>
      setProcessingFiles((prev) => [...prev, ...files.map((file) => ({ file, progress: 0, aiDescribes }))]),
    onProgress: (file: File, progress: number) =>
      setProcessingFiles((prev) =>
        prev.some((p) => p.file === file && p.progress !== progress)
          ? prev.map((p) => (p.file === file ? { ...p, progress } : p))
          : prev
      ),
    // The error itself is shown under the upload button by FileUpload.
    onFailed: (file: File) => setProcessingFiles((prev) => prev.filter((p) => p.file !== file)),
  };

  const showAttachmentConfirmation = (
    attachment: { id: string; fileName: string; description?: string; mimeType: string; fileSize: number; driveFileId: string | null; storageKey?: string | null; storageProvider?: string | null; url?: string; piiCounts?: Record<string, number>; isPrivate?: boolean; aiConsent?: boolean },
    originalFileName: string,
    // What the step the file was added on means by privacy — the fallback when
    // the upload itself did not answer.
    toPrivate: boolean,
    file?: File
  ) => {
    if (file) {
      setProcessingFiles((prev) => prev.filter((p) => p.file !== file));
      if (cancelledUploads.current.delete(file)) {
        if (createdItem) {
          api.attachments.delete(meetingId, selectedSectionId, createdItem.id, attachment.id).catch((err) => {
            console.error("[add-item-wizard] Failed to delete a cancelled upload:", err);
          });
        }
        return;
      }
    }
    setPendingAttachments((prev) => {
      const next = [...prev, { ...attachment, originalFileName, file }];
      if (prev.length === 0) {
        setPendingEdit({ fileName: attachment.fileName, description: attachment.description || "", isPrivate: attachment.isPrivate ?? toPrivate });
      }
      return next;
    });
  };

  // Add Attachment and Cancel both wait on the server. While one is out, a
  // second click added the file twice (confirm) or skipped the next file in the
  // queue (cancel). A failed confirm no longer adds the file locally anyway:
  // that showed the privacy the user chose while the server kept the upload's
  // default, so a file meant to be private could be public.
  const attachmentStepInFlight = useRef(false);
  const [attachmentStep, setAttachmentStep] = useState<"confirming" | "cancelling" | null>(null);
  const [attachmentStepError, setAttachmentStepError] = useState<string | null>(null);

  const confirmAttachment = async (overrides?: { isPrivate?: boolean }) => {
    // "Add as private" saves in the same click that chose it, before state updates.
    const edit = { ...pendingEdit, ...overrides };
    if (!pendingAttachment || !createdItem || attachmentStepInFlight.current) return;
    attachmentStepInFlight.current = true;
    setAttachmentStep("confirming");
    setAttachmentStepError(null);
    try {
      await api.attachments.update(meetingId, selectedSectionId, createdItem.id, pendingAttachment.id, {
        fileName: edit.fileName,
        description: edit.description || undefined,
        isPrivate: edit.isPrivate,
      });
    } catch (err) {
      setAttachmentStepError(`The file was not added. ${saveFailureMessage(err)}`);
      return;
    } finally {
      attachmentStepInFlight.current = false;
      setAttachmentStep(null);
    }
    setAttachments((prev) => [
      ...prev,
      {
        id: pendingAttachment.id,
        agendaItemId: createdItem.id,
        fileName: edit.fileName,
        description: edit.description || undefined,
        mimeType: pendingAttachment.mimeType,
        fileSize: pendingAttachment.fileSize,
        driveFileId: pendingAttachment.driveFileId,
        storageKey: pendingAttachment.storageKey ?? null,
        storageProvider: pendingAttachment.storageProvider ?? null,
        url: pendingAttachment.url,
        sortOrder: prev.length,
        isPrivate: edit.isPrivate,
      },
    ]);
    setPendingAttachments((prev) => {
      const next = prev.slice(1);
      if (next.length > 0) {
        setPendingEdit({ fileName: next[0].fileName, description: next[0].description || "", isPrivate: next[0].isPrivate ?? true });
      }
      return next;
    });
  };

  const cancelAttachment = async () => {
    // Still uploading: drop it now, delete it when the server reports it.
    if (!pendingAttachment && processingHead) {
      cancelledUploads.current.add(processingHead.file);
      setProcessingFiles((prev) => prev.filter((p) => p.file !== processingHead.file));
      return;
    }
    if (!pendingAttachment || !createdItem || attachmentStepInFlight.current) return;
    attachmentStepInFlight.current = true;
    setAttachmentStep("cancelling");
    setAttachmentStepError(null);
    try {
      await api.attachments.delete(meetingId, selectedSectionId, createdItem.id, pendingAttachment.id);
    } catch {
      // Non-fatal: the user is walking away from this file; at worst an
      // orphaned upload remains.
    } finally {
      attachmentStepInFlight.current = false;
      setAttachmentStep(null);
    }
    setPendingAttachments((prev) => {
      const next = prev.slice(1);
      if (next.length > 0) {
        setPendingEdit({ fileName: next[0].fileName, description: next[0].description || "", isPrivate: next[0].isPrivate ?? true });
      }
      return next;
    });
  };

  return (
    <>
      <Dialog
        open={true}
        // Never toggled: Radix renders modal and non-modal dialogs as different
        // components, so flipping this remounts the whole Content subtree —
        // including the Drive button that owns the open Picker — which reset
        // drivePickerOpen and orphaned the Picker's callback. Non-modal for
        // good; outside interactions are ignored only while the Picker is up.
        modal={false}
        onOpenChange={(v) => { if (!v) void handleClose(); }}
      >
        {/* Radix only draws DialogOverlay for modal dialogs, and this one is
            deliberately never modal (see above) — so the dim backdrop that
            makes it read as a modal is drawn here. Portaled so it layers with
            the Content; the Content (mounted after it) stacks above. */}
        <DialogPortal>
          <div
            aria-hidden
            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0"
            data-state="open"
          />
        </DialogPortal>
        <DialogContent
          className="max-w-[100vw] md:max-w-[900px] overflow-hidden p-0 rounded-none md:rounded-lg h-[100dvh] md:h-[min(85vh,700px)]"
          // modal={false} leaves Radix's dismiss-on-outside-interaction armed,
          // and the Google Picker lives outside this Content node — so without
          // these, a click (or the Picker's own load-time focus) is read as an
          // interaction with the page behind it and closes/steals from this
          // dialog. Same guard as DriveConnectModal.
          onInteractOutside={(e) => {
            if (drivePickerOpen) e.preventDefault();
          }}
          // Focus leaving is never a reason to close a wizard mid-flow (the
          // Picker and the upload/consent modals all pull focus away).
          onFocusOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => {
            if (drivePickerOpen) e.preventDefault();
          }}
        >
          <DialogTitle className="sr-only">Add Item</DialogTitle>
          <button
            type="button"
            onClick={() => void handleClose()}
            disabled={saving}
            aria-busy={pendingAction === "close"}
            aria-label="Close"
            className="absolute right-3 top-3 z-10 inline-flex size-8 items-center justify-center rounded-lg transition-colors hover:opacity-80 disabled:opacity-50"
            style={{ background: "rgba(0,0,0,0.06)", color: "var(--text)" }}
          >
            {pendingAction === "close" ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
              <X className="size-4" strokeWidth={2} />
            )}
          </button>
          <div className="flex w-full h-full overflow-hidden">
            {/* Left step-nav panel — desktop only */}
            <div
              className="hidden md:flex flex-col py-8 px-6 shrink-0 bg-muted border-r border-border"
              style={{ width: "220px" }}
            >
              {/* Header */}
              <div className="mb-8 px-1">
                {/* Same size and weight as the Edit Agenda page title
                    (editor-header.tsx), at its full-width value. */}
                <h2
                  className="font-semibold leading-[1.1] tracking-tight"
                  style={{ fontSize: "2.25rem", fontFamily: "var(--font-display)" }}
                >
                  Add Item
                </h2>
              </div>

              {/* Steps */}
              <nav className="flex-1 space-y-1">
                {STEPS.map((s) => {
                  const isActive = step === s.id;
                  const isDone = step > s.id;
                  // Private content carries the burgundy the rest of the product
                  // uses for private content, so the rail says what the step
                  // is for before you reach it.
                  const accent = s.tone === "private" ? "var(--private)" : "hsl(var(--shad-primary))";
                  return (
                    <button
                      key={s.id}
                      onClick={() => isDone ? setStep(s.id as Step) : undefined}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left text-[1rem] transition-colors"
                      style={{
                        fontWeight: isActive ? 600 : 400,
                        color: isActive || s.tone === "private" ? accent : "var(--text-muted)",
                        background: isActive ? "hsl(var(--shad-card))" : "transparent",
                        boxShadow: isActive ? "0 1px 4px rgba(0,0,0,0.06)" : "none",
                        cursor: isDone ? "pointer" : "default",
                      }}
                    >
                      <span
                        className="w-5 h-5 rounded-full flex items-center justify-center shrink-0 text-primary-foreground text-[0.6875rem] font-semibold"
                        style={{
                          background: isDone
                            ? "var(--success, #16a34a)"
                            : isActive
                              ? accent
                              : s.tone === "private"
                                ? "color-mix(in srgb, var(--private) 35%, white)"
                                : "hsl(var(--shad-border))",
                        }}
                      >
                        {isDone ? <Check className="w-3 h-3" strokeWidth={3} /> : s.id}
                      </span>
                      {s.label}
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Right content area */}
            <div className="flex flex-col flex-1 min-w-0">
              <div className="md:hidden px-4 py-3 border-b border-border shrink-0 bg-surface-warm">
                <h2
                  className="font-semibold leading-tight text-primary"
                  style={{ fontSize: "1rem", fontFamily: "var(--font-display)" }}
                >
                  Add Item
                </h2>
                <p className="text-xs font-medium mt-0.5 text-muted-foreground">
                  Step {step} of 3 · {STEPS[step - 1].label}
                </p>
              </div>
              {/* Scrollable content */}
              <div className="flex-1 overflow-y-auto px-4 py-5 md:px-10 md:pb-8 md:pt-14">

                {/* Step 1: Item — what the item IS. Its board-only content
                    (recommended action, private note) lives on step 3. */}
                {step === 1 && (
                  <div>
                    {/* The title carries its own label at this size, so it has
                        neither a field label nor a border — same treatment the
                        composer gives it. */}
                    <input
                      autoFocus
                      type="text"
                      aria-label="Agenda item title"
                      value={title}
                      onChange={(e) => { setTitle(e.target.value); setError(null); }}
                      placeholder="Agenda item title"
                      className="w-full bg-transparent py-2 text-xl md:text-2xl font-semibold text-primary placeholder:text-muted-foreground/50 focus:outline-none"
                      style={{ fontFamily: "var(--font-display)" }}
                    />

                    {/* Stated only while it is true: a public item needs no
                        explaining, and a standing caption is one nobody reads.
                        The title survives — agenda-model.ts blanks a private
                        item rather than dropping it. */}
                    {isPrivate && (
                      <p
                        className="mt-1 flex items-start gap-1.5 text-sm font-medium"
                        style={{ color: "var(--private)" }}
                      >
                        <Lock className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
                        <span>Public notice shows the title only — the board sees the rest.</span>
                      </p>
                    )}

                    {/* Properties are hairline rows, label left and control
                        right — no boxes, so the title stays the only thing on
                        this step with any weight. */}
                    <div className="mt-5 flex items-center gap-4 border-y border-border-light py-3">
                      <span
                        id="wizard-section-label"
                        className="flex-1 text-[1rem] font-normal"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Section
                      </span>
                      <Select
                        value={selectedSectionId || undefined}
                        onValueChange={(v) => { setSelectedSectionId(v); setError(null); }}
                      >
                        <SelectTrigger
                          aria-labelledby="wizard-section-label"
                          className="-mr-2 h-8 w-auto shrink-0 justify-end gap-1.5 border-0 px-2 text-[1rem] md:text-[1rem] font-medium text-text-muted shadow-none"
                        >
                          <SelectValue placeholder="Choose a section…" />
                        </SelectTrigger>
                        {/* border-border/50 + primary-100 hover: same as the
                            agenda edit Tools panel — light gray edge, light
                            blue row highlight (not the green shadcn accent). */}
                        <SelectContent className="border-border/50">
                          {sections.map((s) => (
                            <SelectItem
                              key={s.id}
                              value={s.id}
                              className="focus:bg-primary-100 focus:text-primary-900"
                            >
                              {s.title}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {canMarkPrivate && (
                      <div className="flex items-center gap-4 border-b border-border-light py-3">
                        <span
                          className="flex-1 text-[1rem] font-normal"
                          style={{ color: "var(--text-muted)" }}
                        >
                          Visibility
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={itemIsPrivate}
                          disabled={sectionIsPrivate}
                          title={sectionIsPrivate ? "Items in a private section are always private" : undefined}
                          onClick={() => setIsPrivate((v) => !v)}
                          className={
                            itemIsPrivate
                              ? "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[color:var(--private)] bg-[color:var(--private-bg)] px-3 text-[0.875rem] font-semibold text-[color:var(--private)] transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-70 disabled:hover:opacity-70"
                              : "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-transparent bg-primary/10 px-3 text-[0.875rem] font-semibold text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          }
                        >
                          {itemIsPrivate
                            ? <Lock className="w-[0.9375rem] h-[0.9375rem]" strokeWidth={2} />
                            : <LockOpen className="w-[0.9375rem] h-[0.9375rem]" strokeWidth={2} />}
                          {itemIsPrivate ? "Private item" : "Public item"}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Step 2: Public content — the posted agenda. */}
                {step === 2 && (
                  <div>
                    {(suppressedBy === "section" || suppressedBy === "item") && (
                      <div
                        className="mb-4 flex items-start gap-2.5 rounded-lg border px-3.5 py-3"
                        style={{ borderColor: "var(--private)", background: "var(--private-bg)" }}
                      >
                        <Lock
                          className="w-[1.125rem] h-[1.125rem] shrink-0 mt-0.5"
                          strokeWidth={2.2}
                          style={{ color: "var(--private)" }}
                        />
                        <span className="text-[0.9375rem] leading-relaxed" style={{ color: "var(--private)" }}>
                          {suppressedBy === "section" ? (
                            <>
                              Suppressed from public view — the section{" "}
                              <strong className="font-semibold">{selectedSection?.title}</strong> is
                              marked private. The board still sees everything you add here.
                            </>
                          ) : (
                            <>
                              Suppressed from public view — this item is marked private, so only its
                              title appears on the posted agenda. The board still sees everything you
                              add here.
                            </>
                          )}
                        </span>
                      </div>
                    )}
                    {suppressedBy === "district" && (
                      <p
                        className="mb-4 flex items-center gap-2 text-sm"
                        style={{ color: "var(--text-light)" }}
                      >
                        <EyeOff className="w-4 h-4 shrink-0" strokeWidth={2} />
                        Not published publicly — board and staff only.
                      </p>
                    )}

                    <div
                      className="rounded-lg px-4 py-5 md:px-5"
                      style={{ background: "var(--surface-container-low)" }}
                    >
                      <span
                        className="mb-3 flex items-center gap-1.5 text-xl font-medium"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Public content
                        <LockOpen className="size-3.5 shrink-0" strokeWidth={2.4} aria-hidden />
                      </span>

                      <DescriptionEditor
                        value={description}
                        onChange={setDescription}
                        placeholder="Begin typing the institutional context and justification here…"
                        minHeight="9rem"
                        // Already full-bleed on mobile — see the note on the
                        // Private note field in Step 3 below.
                        disableMobileAutoFullscreen
                        // Same attached header as the item editor's Description.
                        contentBordered
                        mergeLabelIntoToolbar
                        toolsRadius={TOOLBAR_RADIUS_LG}
                        toolbarButtonRadiusClass="rounded-lg"
                        headerLabel={<FieldLabel>Description</FieldLabel>}
                      />

                      <div className="mt-4">{uploadRow(false)}</div>

                      {publicAttachments.length > 0 && (
                        <>{attachmentErrorNotice}<div className="mt-4 space-y-2">{publicAttachments.map(attachmentTile)}</div></>
                      )}
                    </div>
                  </div>
                )}

                {/* Step 3: Private content — a motion, the note behind it, and the
                    files the public does not get. Nothing here reaches the
                    posted agenda: the viewer gates a recommended action on
                    showBoardOnly (viewer/agenda-item.tsx) and the PDF builds
                    the action and the note only for the board version
                    (pdf/agenda-model.ts), both regardless of the item's own
                    privacy flag. */}
                {step === 3 && createdItem && (
                  <div
                    className="rounded-lg px-4 py-5 md:px-5"
                    style={{ background: "var(--private-bg-soft)" }}
                  >
                    <span
                      className="mb-3 flex items-center gap-1.5 text-xl font-medium"
                      style={{ color: "var(--private)" }}
                    >
                      Private content
                      <Lock className="size-3.5 shrink-0" strokeWidth={2.4} aria-hidden />
                    </span>

                    <div className="mb-5">
                      {/* Same attached-header field as the item editor's
                          Recommended Action: the label and the Motion /
                          Statement / Attendance choice sit inside the bordered
                          box as its header, divided from the writing area by a
                          border-bottom. Leaving the box empty is how you get
                          no motion. The On/Off capsule this replaces seeded it
                          with "I move to ", which then had to be suppressed on
                          both write paths so the placeholder did not reach a
                          published agenda. */}
                      <div
                        className="overflow-hidden"
                        style={{
                          border: "1px solid var(--border)",
                          background: "var(--card)",
                          borderRadius: TOOLBAR_RADIUS_LG,
                        }}
                      >
                        <div
                          className="flex flex-col gap-1.5 px-3 py-2 md:flex-row md:flex-wrap md:items-center md:gap-2 md:py-1.5"
                          style={{ borderBottom: "1px solid var(--border)", background: TOOLBAR_TILE_BACKGROUND }}
                        >
                          <div className="md:hidden">
                            <FieldLabel tone="private">Recommended Action</FieldLabel>
                          </div>
                          <div className="flex min-w-0 max-w-full items-center gap-0.5">
                            <div className="hidden items-center gap-0.5 md:flex">
                              <FieldLabel tone="private">Recommended Action</FieldLabel>
                              <div className="mx-1.5 h-4 w-px shrink-0" style={{ background: "var(--border)" }} />
                            </div>
                            <div className="flex h-8 min-w-0 items-center gap-0.5 overflow-x-auto">
                              {(RECOMMENDED_ACTION_TYPES as readonly RecommendedActionType[]).map((t) => {
                                const checked = recommendedActionType === t;
                                const labels: Record<RecommendedActionType, string> = { MOTION: "Motion", STATEMENT: "Statement", ROLL_CALL: "Attendance" };
                                return (
                                  <button
                                    key={t}
                                    type="button"
                                    aria-pressed={checked}
                                    onClick={() => setRecommendedActionType(t)}
                                    className={`${TOOLBAR_BTN_CLASS} font-medium transition-all active:scale-95`}
                                    style={{
                                      fontSize: "0.75rem",
                                      fontWeight: 500,
                                      background: checked ? "rgba(0,0,0,0.08)" : undefined,
                                      color: "var(--text)",
                                      border: "none",
                                      cursor: "pointer",
                                    }}
                                  >
                                    {labels[t]}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                        <textarea
                          ref={recommendedActionRef}
                          value={recommendedAction}
                          onChange={(e) => setRecommendedAction(e.target.value)}
                          rows={2}
                          placeholder={
                            recommendedActionType === "STATEMENT"
                              ? "e.g. The board recognizes…"
                              : recommendedActionType === "ROLL_CALL"
                              ? "e.g. Roll call to establish quorum"
                              : "e.g. Motion to approve as presented"
                          }
                          className="w-full min-w-0 resize-none border-0 bg-transparent px-4 py-3 leading-relaxed transition-colors focus:outline-none focus:ring-0"
                          style={{ color: "var(--text)", fontSize: "1rem", overflow: "hidden" }}
                        />
                      </div>
                    </div>

                    {canWritePrivateNote && (
                      <div className="mb-5">
                        <DescriptionEditor
                          value={privateNote}
                          onChange={setPrivateNote}
                          placeholder="Background the board needs that shouldn&rsquo;t be on the public agenda…"
                          minHeight="7rem"
                          // This modal is already full-bleed on mobile
                          // (100dvh, rounded-none — see the Dialog's own
                          // className) — a second, nested fullscreen
                          // dialog on tap would be redundant.
                          disableMobileAutoFullscreen
                          // Same attached header as the item editor's Private Note.
                          contentBordered
                          mergeLabelIntoToolbar
                          toolsRadius={TOOLBAR_RADIUS_LG}
                          toolbarButtonRadiusClass="rounded-lg"
                          headerLabel={<FieldLabel tone="private">Private Note</FieldLabel>}
                        />
                      </div>
                    )}

                    {uploadRow(true)}

                    {privateAttachments.length > 0 && (
                      <>{attachmentErrorNotice}<div className="mt-4 space-y-2">{privateAttachments.map(attachmentTile)}</div></>
                    )}
                  </div>
                )}
              </div>

              {/* A failure shows here, beside the buttons that caused it: the
                  body above scrolls, and an error at its top can be off screen. */}
              {error && (
                <div
                  role="alert"
                  className="shrink-0 border-t border-border bg-card px-4 py-3 md:px-8"
                >
                  <div className="px-4 py-3 rounded-lg text-sm font-medium bg-destructive/10 text-destructive border border-destructive/30">
                    {error}
                  </div>
                </div>
              )}

              {/* Footer */}
              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-4 md:px-8 md:py-5 border-t border-border shrink-0 bg-card">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleBack}
                  disabled={saving}
                  className="justify-center sm:justify-start text-muted-foreground"
                >
                  <ArrowLeft className="w-4 h-4" />
                  {step === 1 ? "Cancel" : "Back"}
                </Button>

                <div className="flex flex-wrap items-center justify-end gap-2 md:gap-3">
                  <Button
                    type="button"
                    variant="soft"
                    onClick={handleSaveAsDraft}
                    disabled={saving}
                    loading={pendingAction === "draft"}
                  >
                    {pendingAction !== "draft" && <Save className="w-4 h-4" />}
                    <span className="hidden sm:inline">Save as </span>Draft
                  </Button>

                  {canMarkReady && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={handleSubmitAsReady}
                      disabled={saving}
                      loading={pendingAction === "ready"}
                      className="bg-success-bg text-success font-semibold hover:bg-success-bg/80"
                    >
                      {pendingAction !== "ready" && <Check className="w-4 h-4" />}
                      <span className="hidden sm:inline">Submit as </span>Ready
                    </Button>
                  )}

                  {step < 3 && (
                    <Button loading={pendingAction === "next"}
                      type="button"
                      disabled={saving}
                      onClick={handleNextStep}
                    >
                      {pendingAction === "next" ? "Saving…" : "Next"}
                      {pendingAction !== "next" && <ArrowRight className="w-4 h-4" />}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Review Attachment — the shared dialog, stacked over the wizard. */}
      {(pendingAttachment || processingHead) && createdItem && (
        <AttachmentConfirmModal
          attachment={pendingAttachment}
          processing={processingHead}
          previewFile={pendingAttachment?.file}
          previewUrl={
            pendingAttachment && tenantSlug !== undefined
              ? `${tenantSlug ? `/${tenantSlug}` : ""}/api/attachments/${pendingAttachment.id}/file`
              : undefined
          }
          pendingCount={pendingTotal}
          edit={pendingEdit}
          onEditChange={setPendingEdit}
          itemIsPrivate={createdItem.isPrivate === true}
          hasMorePending={hasMorePending}
          onCancel={() => void cancelAttachment()}
          onConfirm={(overrides) => void confirmAttachment(overrides)}
          error={attachmentStepError}
          confirming={attachmentStep === "confirming"}
          cancelling={attachmentStep === "cancelling"}
          location={{ meetingId, sectionId: selectedSectionId, itemId: createdItem.id }}
        />
      )}
    </>
  );
}
