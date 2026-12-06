"use client";

import { useState, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import Link from "next/link";
import {
  ChevronDown,
  GripVertical,
  Trash2,
  Plus,
  Loader2,
  Pencil,
  Check,
  X,
} from "lucide-react";
import { useRole } from "@/lib/role-context";
import { useSaveGuard } from "@/lib/use-save-guard";
import { createApi } from "@/lib/api-client";
import { saveFailureMessage } from "@/lib/save-failure";
import { HelpTooltip } from "@/components/help-tooltip";
import DescriptionEditor from "@/components/description-editor";
import type {
  RecommendedActionType,
  Template,
  TemplateSection,
  TemplateItem,
} from "@/lib/types";
import { RECOMMENDED_ACTION_TYPES } from "@/lib/types";
import {
  SortableSection,
  type AgendaEditorSection,
} from "@/components/agenda-editor/agenda-editor";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { FadeIn } from "@/components/fade-in";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";

// Local-edit shape: TemplateSection / TemplateItem with `id` optionally undefined
// for rows the user just added. The PUT endpoint diffs by id on save.
// `_clientId` is a stable client-side key used for React keys and dnd-kit; it
// stays the same across the save round-trip even when the server assigns a new
// `id`. Falls back to the server id for rows loaded from the server.
type EditableItem = Omit<TemplateItem, "id" | "sectionId"> & {
  id?: string;
  sectionId?: string;
  _clientId: string;
};
type EditableSection = Omit<TemplateSection, "id" | "templateId" | "items"> & {
  id?: string;
  templateId?: string;
  _clientId: string;
  items: EditableItem[];
};
type EditableTemplate = Omit<Template, "sections"> & { sections: EditableSection[] };

function makeClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `c-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

function toEditable(t: Template): EditableTemplate {
  return {
    ...t,
    sections: t.sections.map((s) => ({
      ...s,
      _clientId: s.id,
      items: s.items.map((i) => ({ ...i, _clientId: i.id })),
    })),
  };
}

// After a save, merge server-assigned IDs from `fresh` into `current` without
// overwriting content being edited. `saved` is the snapshot that was sent to
// the server — it identifies which sections/items were new (id === undefined).
function applyServerIds(
  current: EditableTemplate,
  saved: EditableTemplate,
  fresh: EditableTemplate
): EditableTemplate {
  // Positions of id-less sections in `saved` correspond 1:1 to sections in
  // `fresh` (same sortOrder sequence sent in the PUT body).
  const savedNewSecPositions = saved.sections
    .map((s, i) => (s.id ? null : i))
    .filter((i): i is number => i !== null);

  let newSecConsumed = 0;

  const mergedSections = current.sections.map((sec): EditableSection => {
    if (sec.id) {
      const savedSec = saved.sections.find((s) => s.id === sec.id);
      const freshSec = fresh.sections.find((s) => s.id === sec.id);
      if (!savedSec || !freshSec) return sec;

      const savedNewItemPositions = savedSec.items
        .map((it, j) => (it.id ? null : j))
        .filter((j): j is number => j !== null);

      let newItemConsumed = 0;
      const mergedItems = sec.items.map((item): EditableItem => {
        if (item.id) return item;
        const savedJ = savedNewItemPositions[newItemConsumed++];
        if (savedJ === undefined) return item;
        const freshItem = freshSec.items[savedJ];
        return freshItem?.id
          ? { ...item, id: freshItem.id, sectionId: freshItem.sectionId }
          : item;
      });

      return { ...sec, items: mergedItems };
    } else {
      const savedIdx = savedNewSecPositions[newSecConsumed++];
      if (savedIdx === undefined) return sec;
      const freshSec = fresh.sections[savedIdx];
      if (!freshSec?.id) return sec;

      let newItemIdx = 0;
      const mergedItems = sec.items.map((item): EditableItem => {
        if (item.id) return item;
        const freshItem = freshSec.items[newItemIdx++];
        return freshItem?.id
          ? { ...item, id: freshItem.id, sectionId: freshItem.sectionId }
          : item;
      });

      return { ...sec, id: freshSec.id, templateId: freshSec.templateId, items: mergedItems };
    }
  });

  return { ...current, sections: mergedSections };
}

export default function TemplatesSettingsPage() {
  const { role, tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  // deferRefresh: true — this page is never its own visible route. Visiting
  // /admin/settings/templates is always intercepted by <SettingsModalMount />
  // into "open the Templates panel, park on the underlying page" (see
  // settings-modal-mount.tsx), so its autosave writes are always made while
  // some OTHER route (usually /dashboard) sits behind the modal. Without this,
  // every debounced autosave tick called router.refresh() on that hidden
  // route ~500ms later, which re-runs AppShell (src/app/app-shell.tsx) and
  // forces every useRole() consumer — including the persistent sidebar — to
  // re-render for a page the user isn't even looking at (the "sidebar
  // flashing while editing Templates" bug). The agenda/item editors hit the
  // same class of problem for the same reason (see @/lib/tenant-data-freshness
  // and route-skeleton.ts's routeRendersNoServerData) and already use this
  // option; the pending invalidation is not lost, it simply waits and flushes
  // on the next real navigation (link click, back/forward, tab hidden).
  const api = useMemo(() => createApi(tenantSlug, { deferRefresh: true }), [tenantSlug]);

  const [allTemplates, setAllTemplates] = useState<EditableTemplate[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  // The panel paints as one thing or not at all: the header used to arrive
  // ahead of the content and sit above a loading line, so a cold open read as
  // three separate paints. The gate also holds the mark once it appears, so a
  // load that lands a moment later cannot flash it. See settings-panel-loading.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(loaded);
  const [saveStatus, setSaveStatus] = useState<"" | "saving" | "saved" | "error">("");
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [reorderingSections, setReorderingSections] = useState(false);
  const [editTemplateModalOpen, setEditTemplateModalOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [creatingTemplate, setCreatingTemplate] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState("");

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedRef = useRef<Map<string, string>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  // Templates whose last save failed. The "Save failed" state stays up until
  // every one of them has saved, so a failure is never a 3-second flash.
  const failedIdsRef = useRef<Set<string>>(new Set());
  const lastFailureRef = useRef<string | null>(null);
  // Tells the settings modal whether an autosave is queued, running or failed, so
  // closing the panel inside the debounce window (or after a failure) does not
  // silently throw the edit away.
  const guard = useSaveGuard();
  const [saveError, setSaveError] = useState<string | null>(null);
  // Templates whose save was requested while one was already in flight. The
  // request is not dropped: when the in-flight save finishes it bumps
  // `saveNonce`, which re-runs the debounce below against the state that now
  // carries the server's ids.
  const pendingSaveRef = useRef<Set<string>>(new Set());
  const [saveNonce, setSaveNonce] = useState(0);
  // The latest templates, for the leave-the-template flush. That flush runs in
  // an effect cleanup, whose closure holds an older render's state — saving
  // from it is how a stale, id-less copy of a new item used to be sent after
  // the server had already created it (the server then deleted and re-created
  // the item, and every later save was refused). A layout effect keeps this
  // current before any passive cleanup reads it.
  const templatesRef = useRef<EditableTemplate[]>([]);
  useLayoutEffect(() => {
    templatesRef.current = allTemplates;
  }, [allTemplates]);

  const active = allTemplates.find((t) => t.id === activeId) ?? null;

  // Load templates and section-descriptions setting on mount.
  // A superseded run (React StrictMode mounts effects twice in development)
  // must not apply its answer: arriving after the user had picked a template,
  // it used to switch the editor back to the first one and replace any edits
  // made in between with the server copy.
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.templates.list(), api.settings.get()])
      .then(([list, _settings]) => {
        if (cancelled) return;
        const editable = list.map(toEditable);
        setAllTemplates(editable);
        const defaultTemplate = editable.find((t) => t.isDefault) ?? editable[0] ?? null;
        const first = editable[0] ?? defaultTemplate;
        setActiveId(first?.id ?? null);
        // Default sections to collapsed so the editor opens with a tidy outline.
        if (first) {
          setCollapsedSections(new Set(first.sections.map((s) => s._clientId)));
        }
        for (const t of editable) lastSavedRef.current.set(t.id, JSON.stringify(t));
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // What the modal should be told, from the state of every template at once:
  // anything still running (or queued) wins, then any failure, else all saved.
  const reportGuard = () => {
    if (inFlightRef.current.size > 0) guard.saving();
    else if (failedIdsRef.current.size > 0) guard.failed(lastFailureRef.current);
    else guard.saved();
  };

  // Imperative save — used by the debounce timer AND by the cleanup path so a
  // tab switch within the debounce window doesn't drop unsaved edits.
  const performSave = async (template: EditableTemplate, snap: string) => {
    if (inFlightRef.current.has(template.id)) {
      pendingSaveRef.current.add(template.id);
      return;
    }
    inFlightRef.current.add(template.id);
    setSaveStatus("saving");
    setSaveError(null);
    guard.saving();
    try {
      // The PUT response already includes the updated template with
      // server-assigned IDs, so no separate GET is needed.
      const updated = await api.templates.update(template.id, {
        name: template.name,
        isDefault: template.isDefault,
        sections: template.sections.map((s, i) => ({
          id: s.id,
          title: s.title,
          description: s.description ?? "",
          motion: s.motion ?? "",
          sortOrder: i,
          isPrivate: s.isPrivate,
          items: s.items.map((it, j) => ({
            id: it.id,
            title: it.title,
            description: it.description,
            recommendedAction: it.recommendedAction,
            recommendedActionType: it.recommendedActionType ?? "MOTION",
            sortOrder: j,
            isPrivate: it.isPrivate,
          })),
        })),
      });
      lastSavedRef.current.set(template.id, snap);

      const freshEditable = toEditable(updated);
      const wasDefaultFlip = template.isDefault;

      // Merge server IDs into current state without overwriting in-progress
      // edits. Using applyServerIds instead of replacing with freshEditable
      // means typing during the save window is preserved. `_clientId` is
      // stable across the save round-trip so editingItemId stays valid.
      setAllTemplates((prev) =>
        prev.map((t) => {
          if (t.id !== template.id) {
            return wasDefaultFlip ? { ...t, isDefault: false } : t;
          }
          return applyServerIds(t, template, freshEditable);
        })
      );

      // Store what the server now has so the debounce can compare correctly.
      // Use applyServerIds on the snapshot (not freshEditable directly) so
      // property insertion order matches what JSON.stringify(active) produces,
      // preventing a spurious re-save when nothing changed.
      lastSavedRef.current.set(template.id, JSON.stringify(applyServerIds(template, template, freshEditable)));

      if (wasDefaultFlip) {
        for (const [id, json] of lastSavedRef.current.entries()) {
          if (id === template.id) continue;
          try {
            const parsed = JSON.parse(json) as EditableTemplate;
            if (parsed.isDefault) {
              parsed.isDefault = false;
              lastSavedRef.current.set(id, JSON.stringify(parsed));
            }
          } catch { /* skip */ }
        }
      }
      failedIdsRef.current.delete(template.id);
      if (failedIdsRef.current.size > 0) {
        // Another template still has unsaved edits: stay in the failed state.
        setSaveStatus("error");
      } else {
        setSaveStatus("saved");
        setTimeout(() => setSaveStatus((s) => (s === "saved" ? "" : s)), 1500);
      }
    } catch (err) {
      console.error("[settings/templates] autosave failed:", err);
      failedIdsRef.current.add(template.id);
      lastFailureRef.current = saveFailureMessage(err);
      setSaveError(lastFailureRef.current);
      setSaveStatus("error");
    } finally {
      inFlightRef.current.delete(template.id);
      // A queued re-save is about to start: stay "saving" rather than flicker idle.
      if (pendingSaveRef.current.delete(template.id)) {
        guard.saving();
        setSaveNonce((n) => n + 1);
      } else {
        reportGuard();
      }
    }
  };

  // Debounced save for the active template. Each change restarts the timer,
  // and the timer saves the state of the render that scheduled it — which is
  // the latest, since any newer change would have replaced the timer.
  useEffect(() => {
    if (!loaded || !active) return;
    const id = active.id;
    const snap = JSON.stringify(active);
    if (lastSavedRef.current.get(id) === snap) {
      // Back to what the server has: nothing is queued any more.
      reportGuard();
      return;
    }
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    // Queued counts as saving: the modal waits for it instead of closing on top of it.
    guard.saving();
    const timer = setTimeout(() => {
      saveTimerRef.current = null;
      void performSave(active, snap);
    }, 700);
    saveTimerRef.current = timer;
    return () => {
      // Only cancel here. This cleanup also runs on every ordinary re-render
      // (each keystroke, and the id merge after a save returns), and flushing
      // from it would save this render's now-outdated snapshot. Leaving the
      // template is handled by the flush effect below.
      if (saveTimerRef.current === timer) {
        clearTimeout(timer);
        saveTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, loaded, saveNonce]);

  // Leaving a template (switching to another, or closing the panel) inside
  // the debounce window must not drop its unsaved edits: flush the LATEST
  // state of the template being left.
  useEffect(() => {
    if (!activeId) return;
    const id = activeId;
    return () => {
      const latest = templatesRef.current.find((t) => t.id === id);
      if (!latest) return;
      const snap = JSON.stringify(latest);
      // Read at cleanup time on purpose: the latest "what's on the server".
      // eslint-disable-next-line react-hooks/exhaustive-deps
      if (lastSavedRef.current.get(id) !== snap) void performSave(latest, snap);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  if (role !== "SUPERUSER" && role !== "PLATFORM_ADMIN") {
    return (
      <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
        <p style={{ color: "var(--text-muted)", fontSize: "1.125rem" }}>
          Access denied. Only administrators can view settings.
        </p>
        <Link href={`${prefix}/dashboard`} className="mt-2 inline-block" style={{ color: "var(--primary-500)", fontSize: "1rem" }}>
          &larr; Back to Meetings
        </Link>
      </div>
    );
  }

  const updateActive = (mut: (t: EditableTemplate) => EditableTemplate) => {
    if (!active) return;
    setAllTemplates((prev) => prev.map((t) => (t.id === active.id ? mut(t) : t)));
  };

  // Re-sends the latest state of every template whose save failed.
  const retryFailedSaves = () => {
    for (const id of [...failedIdsRef.current]) {
      const latest = templatesRef.current.find((t) => t.id === id);
      if (!latest) {
        failedIdsRef.current.delete(id);
        reportGuard();
        continue;
      }
      void performSave(latest, JSON.stringify(latest));
    }
  };

  const createTemplate = async () => {
    const name = newTemplateName.trim() || "Untitled template";
    setCreatingTemplate(true);
    try {
      const created = await api.templates.create({
        name,
        sourceTemplateId: active?.id,
      });
      const editable = toEditable(created);
      setAllTemplates((prev) => [...prev, editable]);
      lastSavedRef.current.set(editable.id, JSON.stringify(editable));
      setActiveId(editable.id);
      setNewTemplateName("");
    } catch (err) {
      console.error("Failed to create template", err);
    } finally {
      setCreatingTemplate(false);
    }
  };

  const deleteActiveTemplate = async () => {
    if (!active) return;
    try {
      await api.templates.delete(active.id);
      const remaining = allTemplates.filter((t) => t.id !== active.id);
      setAllTemplates(remaining);
      lastSavedRef.current.delete(active.id);
      const next = remaining[0] ?? null;
      setActiveId(next?.id ?? null);
      if (next) setCollapsedSections(new Set(next.sections.map((s) => s._clientId)));
      setEditingItemId(null);
    } catch (err) {
      console.error("Failed to delete template", err);
    }
  };

  // Section / item handlers — all keyed by `_clientId` (stable across saves).
  const findSectionIdx = (clientId: string) =>
    active?.sections.findIndex((s) => s._clientId === clientId) ?? -1;

  // Templates store plain titles only — the meeting-creation flow applies
  // "1." / "A." numbering when a template is used. Storing prefixes here too
  // would produce doubled labels like "1. 1. Roll Call" in new meetings.
  const addSectionAt = (position: number) => {
    updateActive((t) => {
      const updated = [...t.sections];
      updated.splice(position, 0, {
        _clientId: makeClientId(),
        title: "New Section",
        description: "",
        motion: "",
        sortOrder: position,
        isPrivate: false,
        items: [],
      });
      return {
        ...t,
        sections: updated.map((s, i) => ({ ...s, sortOrder: i })),
      };
    });
  };

  const removeSection = (clientId: string) => {
    updateActive((t) => ({
      ...t,
      sections: t.sections
        .filter((s) => s._clientId !== clientId)
        .map((s, i) => ({ ...s, sortOrder: i })),
    }));
    setEditingItemId(null);
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      next.delete(clientId);
      return next;
    });
  };

  const renameSection = (clientId: string, title: string) => {
    updateActive((t) => ({
      ...t,
      sections: t.sections.map((s) =>
        s._clientId === clientId ? { ...s, title } : s
      ),
    }));
  };

  const toggleSectionFlag = (clientId: string, key: "isPrivate") => {
    updateActive((t) => ({
      ...t,
      sections: t.sections.map((s) =>
        s._clientId === clientId ? { ...s, [key]: !s[key] } : s
      ),
    }));
  };

  const updateSectionDescription = (clientId: string, description: string) => {
    updateActive((t) => ({
      ...t,
      sections: t.sections.map((s) =>
        s._clientId === clientId ? { ...s, description } : s
      ),
    }));
  };

  const updateSectionMotion = (clientId: string, motion: string) => {
    updateActive((t) => ({
      ...t,
      sections: t.sections.map((s) =>
        s._clientId === clientId ? { ...s, motion } : s
      ),
    }));
  };

  const reorderSections = (activeClientId: string, overClientId: string) => {
    updateActive((t) => {
      const oldIndex = t.sections.findIndex((s) => s._clientId === activeClientId);
      const newIndex = t.sections.findIndex((s) => s._clientId === overClientId);
      if (oldIndex === -1 || newIndex === -1) return t;
      return {
        ...t,
        sections: arrayMove(t.sections, oldIndex, newIndex).map((s, i) => ({ ...s, sortOrder: i })),
      };
    });
  };

  const addItem = (sectionClientId: string) => {
    const newItemClientId = makeClientId();
    updateActive((t) => ({
      ...t,
      sections: t.sections.map((s) => {
        if (s._clientId !== sectionClientId) return s;
        return {
          ...s,
          items: [
            ...s.items,
            {
              _clientId: newItemClientId,
              title: "New Item",
              description: "",
              recommendedAction: "",
              recommendedActionType: "MOTION",
              sortOrder: s.items.length,
              isPrivate: false,
            },
          ],
        };
      }),
    }));
    setEditingItemId(newItemClientId);
  };

  const removeItem = (sectionClientId: string, itemClientId: string) => {
    updateActive((t) => ({
      ...t,
      sections: t.sections.map((s) => {
        if (s._clientId !== sectionClientId) return s;
        return {
          ...s,
          items: s.items
            .filter((i) => i._clientId !== itemClientId)
            .map((item, idx) => ({ ...item, sortOrder: idx })),
        };
      }),
    }));
    if (editingItemId === itemClientId) setEditingItemId(null);
  };

  const toggleItemPrivate = (sectionClientId: string, itemClientId: string) => {
    updateActive((t) => ({
      ...t,
      sections: t.sections.map((s) => {
        if (s._clientId !== sectionClientId) return s;
        return {
          ...s,
          items: s.items.map((i) =>
            i._clientId === itemClientId ? { ...i, isPrivate: !i.isPrivate } : i
          ),
        };
      }),
    }));
  };

  const reorderItems = (sectionClientId: string, activeId: string, overId: string) => {
    updateActive((t) => ({
      ...t,
      sections: t.sections.map((s) => {
        if (s._clientId !== sectionClientId) return s;
        const oldIndex = s.items.findIndex((i) => i._clientId === activeId);
        const newIndex = s.items.findIndex((i) => i._clientId === overId);
        if (oldIndex === -1 || newIndex === -1) return s;
        return {
          ...s,
          items: arrayMove(s.items, oldIndex, newIndex).map((item, idx) => ({
            ...item,
            sortOrder: idx,
          })),
        };
      }),
    }));
  };

  const updateItem = (
    sectionClientId: string,
    itemClientId: string,
    patch: Partial<Pick<EditableItem, "title" | "description" | "recommendedAction" | "recommendedActionType">>
  ) => {
    updateActive((t) => ({
      ...t,
      sections: t.sections.map((s) => {
        if (s._clientId !== sectionClientId) return s;
        return {
          ...s,
          items: s.items.map((i) =>
            i._clientId === itemClientId ? { ...i, ...patch } : i
          ),
        };
      }),
    }));
  };

  const handleSectionDragEnd = (event: DragEndEvent) => {
    const { active: a, over } = event;
    if (!over || a.id === over.id) return;
    reorderSections(String(a.id), String(over.id));
  };

  // Editable view → AgendaEditorSection (uses `_clientId` as id for dnd-kit).
  const editorSections: AgendaEditorSection[] = (active?.sections ?? []).map((s) => ({
    id: s._clientId,
    title: s.title,
    description: s.description,
    motion: s.motion,
    motionIsReady: false,
    descriptionIsPrivate: false,
    descriptionIsReady: false,
    sortOrder: s.sortOrder,
    isPrivate: s.isPrivate,
    motionSortOrder: 0,
    items: s.items.map((i) => ({
      id: i._clientId,
      title: i.title,
      isPrivate: i.isPrivate,
    })),
  }));

  // Resolve a section _clientId → its full editable item by item _clientId.
  const findItem = (sectionClientId: string, itemClientId: string): EditableItem | undefined =>
    active?.sections.find((s) => s._clientId === sectionClientId)?.items.find((i) => i._clientId === itemClientId);

  void findSectionIdx;

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
      {!loadPending && (
        <FadeIn y={-8} className="mb-8">
          <div className="flex items-center justify-between">
            <h1
              className="font-semibold tracking-tight heading-accent"
              style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
            >
              Meeting Templates
            </h1>
            <span
              style={{
                fontSize: "0.875rem",
                color:
                  saveStatus === "saved"
                    ? "var(--success)"
                    : saveStatus === "error"
                    ? "var(--danger)"
                    : saveStatus === "saving"
                    ? "var(--text-light)"
                    : "transparent",
                transition: "color 0.2s",
              }}
            >
              {saveStatus === "saving"
                ? "Saving..."
                : saveStatus === "saved"
                ? "Saved"
                : saveStatus === "error"
                ? "Save failed"
                : "Saved"}
            </span>
          </div>
          {saveStatus === "error" && (
            <div
              role="alert"
              className="mt-2 flex flex-wrap items-center gap-3 rounded-lg px-3 py-2"
              style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "0.875rem" }}
            >
              <span>{saveError ?? "Couldn't save your changes."} Your latest edits are not saved yet.</span>
              <button type="button" onClick={retryFailedSaves} className="font-medium underline">
                Retry
              </button>
            </div>
          )}
          <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
            Reusable agenda blueprints. The ★ template is applied to every new meeting unless another is picked by name.
          </p>
        </FadeIn>
      )}

      {loadPending ? (
        <SettingsPanelLoading visible={loaderVisible} />
      ) : (
      <>

      {/* Template selector — disabled while reordering so a half-finished
          drag doesn't get committed against the wrong template. */}
      <FadeIn delay={0.08}
        data-tour="templates-tabs"
        className="mb-4 flex flex-wrap gap-2 items-center">
        <div className="relative">
          <select
            value={activeId ?? ""}
            disabled={reorderingSections}
            onChange={(e) => {
              const id = e.target.value;
              setActiveId(id);
              const next = allTemplates.find((t) => t.id === id);
              if (next) setCollapsedSections(new Set(next.sections.map((s) => s._clientId)));
              setEditingItemId(null);
            }}
            className="appearance-none rounded-lg px-3 py-2 pr-9 font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            style={{
              fontSize: "0.875rem",
              border: "1px solid var(--border)",
              background: "var(--surface)",
              color: "var(--text)",
              minWidth: 240,
            }}
            title={reorderingSections ? "Finish reordering before switching templates" : undefined}
          >
            {allTemplates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.isDefault ? "★ " : ""}
                {t.name || "Untitled"}
              </option>
            ))}
          </select>
          <ChevronDown
            className="absolute right-2.5 top-1/2 w-4 h-4 pointer-events-none"
            style={{ transform: "translateY(-50%)", color: "var(--text-light)" }}
          />
        </div>

        <div className="flex items-center gap-2 ml-auto">
          <label
            htmlFor="new-template-name"
            className="font-medium"
            style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}
          >
            Additional Templates
          </label>
          <input
            id="new-template-name"
            type="text"
            value={newTemplateName}
            onChange={(e) => setNewTemplateName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && createTemplate()}
            placeholder={active ? `Clone "${active.name}" as…` : "New template name…"}
            disabled={reorderingSections}
            className="rounded-lg px-3 py-2 transition-colors disabled:opacity-50"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem", width: 220 }}
          />
          <button
            type="button"
            onClick={createTemplate}
            disabled={creatingTemplate || reorderingSections}
            aria-busy={creatingTemplate || undefined}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg font-medium text-white transition-colors disabled:opacity-50"
            style={{ background: "var(--primary-600)", fontSize: "0.875rem" }}
          >
            {creatingTemplate ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Plus className="w-4 h-4" />}
            {creatingTemplate ? "Creating…" : "New"}
          </button>
        </div>
      </FadeIn>

      {/* Editor area — same shape as the meeting editor */}
      {active ? (
        <FadeIn y={8}
        key={active.id}
          data-tour="templates-editor"
          className="mb-6">
          {/* Top action row:
                Left  — Edit Template Settings + collapse/expand all + reorder grip
                Right — delete this template */}
          <div className="flex items-center mb-3 gap-2">
            <button
              type="button"
              onClick={() => setEditTemplateModalOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md font-medium transition-colors"
              style={{
                fontSize: "0.875rem",
                background: "var(--surface-container-lowest, #fff)",
                color: "var(--primary-700)",
                border: "1px solid var(--border)",
              }}
            >
              <Pencil className="w-4 h-4" />
              Edit Template Settings
            </button>

            {!reorderingSections ? (
              <>
                <button
                  onClick={() => {
                    const allCollapsed = active.sections.every((s) => collapsedSections.has(s._clientId));
                    if (allCollapsed) {
                      setCollapsedSections(new Set());
                    } else {
                      setCollapsedSections(new Set(active.sections.map((s) => s._clientId)));
                    }
                  }}
                  className="p-2 rounded-md transition-colors hover:bg-black/5"
                  style={{ color: "var(--text-light)" }}
                  title={active.sections.every((s) => collapsedSections.has(s._clientId)) ? "Expand all sections" : "Collapse all sections"}
                >
                  <ChevronDown
                    className="w-4 h-4 transition-transform"
                    style={{ transform: active.sections.every((s) => collapsedSections.has(s._clientId)) ? "rotate(-90deg)" : "rotate(0deg)" }}
                  />
                </button>
                {active.sections.length > 1 && (
                  <button
                    onClick={() => setReorderingSections(true)}
                    className="p-2 rounded-md transition-colors hover:bg-black/5"
                    style={{ color: "var(--text-light)" }}
                    title="Reorder sections"
                  >
                    <GripVertical className="w-4 h-4" />
                  </button>
                )}
              </>
            ) : (
              <button
                onClick={() => setReorderingSections(false)}
                className="inline-flex items-center gap-1.5 font-semibold px-3.5 h-9 rounded-md"
                style={{
                  fontSize: "0.875rem",
                  background: "var(--primary-900)",
                  color: "#fff",
                  border: "1px solid var(--primary-600)",
                }}
              >
                <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                Done Reordering
              </button>
            )}

            {/* Far right: delete template */}
            {!reorderingSections && (
              <button
                type="button"
                onClick={() => setDeleteConfirmOpen(true)}
                className="ml-auto p-2 rounded-md transition-colors hover:bg-black/5"
                style={{ color: "var(--danger)" }}
                title="Delete this template"
                aria-label="Delete this template"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>

          <DndContext
            id="dnd-template-sections"
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleSectionDragEnd}
          >
            <SortableContext items={editorSections.map((s) => s.id)} strategy={verticalListSortingStrategy}>
              <div className="space-y-3">
                {editorSections.map((section, idx) => (
                  <SortableSection
                    key={section.id}
                    section={section}
                    isAdmin={true}
                    isAdminOrAbove={true}
                    staffReadOnly={false}
                    reorderingMode={reorderingSections}
                    tagFirstItem={idx === 0}
                    collapsed={collapsedSections.has(section.id)}
                    canMarkReady={false}
                    features={{
                      attachments: false,
                      itemStatus: false,
                      privateToggle: true,
                    }}
                    editingItemId={editingItemId ?? undefined}
                    onItemSelect={(item) => setEditingItemId(editingItemId === item.id ? null : item.id)}
                    onToggleCollapse={() => {
                      setCollapsedSections((prev) => {
                        const next = new Set(prev);
                        if (next.has(section.id)) next.delete(section.id);
                        else next.add(section.id);
                        return next;
                      });
                    }}
                    onTogglePrivate={() => toggleSectionFlag(section.id, "isPrivate")}
                    onRemove={() => removeSection(section.id)}
                    onRename={(title) => renameSection(section.id, title)}
                    onAddItem={() => addItem(section.id)}
                    onRemoveItem={(itemId) => removeItem(section.id, itemId)}
                    onToggleItemPrivate={(itemId) => toggleItemPrivate(section.id, itemId)}
                    onReorderItems={(activeId, overId) => reorderItems(section.id, activeId, overId)}
                    onUpdateDescription={(desc) => updateSectionDescription(section.id, desc)}
                    onUpdateMotion={(motionText) => updateSectionMotion(section.id, motionText)}
                    onUpdateMotionIsReady={() => {}}
                    onUpdateMotionSortOrder={() => {}}
                    onUpdateDescriptionIsReady={() => {}}
                    onUpdateDescriptionIsPrivate={() => {}}
                    renderItemEditor={(item) => {
                      const editable = findItem(section.id, item.id);
                      if (!editable) return null;
                      const prefixMatch = editable.title.match(/^([A-Z]\.|[A-Z]\.\s*\d+\.|\d+(?:\.\d+)?)\s/);
                      const titlePrefix = prefixMatch ? prefixMatch[0] : "";
                      const titleName = editable.title.replace(titlePrefix, "");
                      return (
                        <div
                          className="ml-12 mt-1 mb-2 rounded-md p-3 space-y-3"
                          style={{ background: "var(--card)", border: "1px solid var(--border)" }}
                        >
                          <div>
                            <label className="block font-medium mb-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>Title</label>
                            <div className="flex items-center gap-2">
                              {titlePrefix && (
                                <span className="shrink-0 font-semibold" style={{ color: "var(--primary-900)", fontSize: "0.9375rem" }}>
                                  {titlePrefix.trim()}
                                </span>
                              )}
                              <input
                                type="text"
                                value={titleName}
                                onChange={(e) => updateItem(section.id, item.id, { title: titlePrefix + e.target.value })}
                                placeholder="Item title"
                                className="flex-1 rounded-md px-3 py-2"
                                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                              />
                            </div>
                          </div>
                          <div>
                            <label className="block font-medium mb-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>Description</label>
                            <DescriptionEditor
                              key={`${item.id}-description`}
                              value={editable.description}
                              onChange={() => {}}
                              onBlur={(html) => {
                                if (html !== editable.description) {
                                  updateItem(section.id, item.id, { description: html });
                                }
                              }}
                              placeholder="Optional description…"
                              minHeight="6rem"
                            />
                          </div>
                          <div>
                            <label className="block font-medium mb-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>Recommended Action</label>
                            <div className="flex gap-3 items-start">
                              <div className="flex flex-col gap-0.5 shrink-0" style={{ minWidth: "7rem" }}>
                                {(RECOMMENDED_ACTION_TYPES as readonly RecommendedActionType[]).map((t) => {
                                  const currentType = editable.recommendedActionType ?? "MOTION";
                                  const checked = currentType === t;
                                  const labels: Record<RecommendedActionType, string> = { MOTION: "Motion", STATEMENT: "Statement", ROLL_CALL: "Attendance" };
                                  return (
                                    <label
                                      key={t}
                                      className="inline-flex items-center gap-2 cursor-pointer select-none"
                                      style={{ fontSize: "0.875rem", color: checked ? "var(--text)" : "var(--text-muted)" }}
                                    >
                                      <input
                                        type="radio"
                                        name={`templateItemActionType-${item.id}`}
                                        checked={checked}
                                        onChange={() => updateItem(section.id, item.id, { recommendedActionType: t })}
                                        style={{ accentColor: "var(--accent-600)" }}
                                      />
                                      {labels[t]}
                                    </label>
                                  );
                                })}
                              </div>
                              <textarea
                                value={(editable.recommendedAction ?? "").replace(/<[^>]*>/g, "")}
                                onChange={(e) => updateItem(section.id, item.id, { recommendedAction: e.target.value })}
                                placeholder={
                                  (editable.recommendedActionType ?? "MOTION") === "STATEMENT"
                                    ? "e.g. The board recognizes…"
                                    : (editable.recommendedActionType ?? "MOTION") === "ROLL_CALL"
                                    ? "e.g. Roll call to establish quorum"
                                    : "e.g. Motion to approve as presented"
                                }
                                rows={3}
                                className="flex-1 rounded-md px-3 py-2 resize-y"
                                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                              />
                            </div>
                          </div>
                          <div className="flex items-center justify-end">
                            <button
                              onClick={() => setEditingItemId(null)}
                              className="px-3 py-1.5 rounded-md font-medium text-white"
                              style={{ background: "var(--primary-600)", fontSize: "0.8125rem" }}
                            >
                              Done
                            </button>
                          </div>
                        </div>
                      );
                    }}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>

          <div
            className="flex justify-center mt-6"
            aria-hidden={reorderingSections ? "true" : undefined}
            style={reorderingSections ? { opacity: 0.4, pointerEvents: "none", userSelect: "none" } : undefined}
          >
            <button
              onClick={() => addSectionAt(active.sections.length)}
              disabled={reorderingSections}
              className="flex items-center gap-2 px-6 py-2.5 rounded-md font-medium transition-colors hover:opacity-80 disabled:cursor-default"
              style={{
                fontSize: "0.9375rem",
                background: "var(--surface-container-lowest, #fff)",
                color: "var(--primary-700)",
                border: "1px solid var(--border)",
              }}
            >
              <Plus className="w-4 h-4" />
              Create New Agenda Section
            </button>
          </div>
        </FadeIn>
      ) : (
        <div
          className="rounded-xl p-8 mb-6 text-center"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)" }}
        >
          <p style={{ color: "var(--text-muted)" }}>No templates yet. Create one to get started.</p>
        </div>
      )}

      {/* Edit Template Settings modal */}
      {active && editTemplateModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(0,0,0,0.55)" }}
          onClick={() => setEditTemplateModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl overflow-hidden flex flex-col max-h-[90vh]"
            style={{ background: "var(--card)", boxShadow: "var(--shadow-lg)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-4 flex items-center justify-between"
              style={{ borderBottom: "1px solid var(--border-light)", background: "var(--surface-warm)" }}
            >
              <h2
                className="font-semibold tracking-tight"
                style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "1.125rem" }}
              >
                Template Settings
              </h2>
              <button
                onClick={() => setEditTemplateModalOpen(false)}
                className="p-1.5 rounded-md transition-colors hover:bg-black/5"
                style={{ color: "var(--text-light)" }}
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto">
              <div className="grid grid-cols-1 gap-4">
                <div>
                  <label className="block font-medium mb-1.5" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>Name</label>
                  <input
                    type="text"
                    value={active.name}
                    onChange={(e) => updateActive((t) => ({ ...t, name: e.target.value }))}
                    className="w-full rounded-lg px-4 py-3"
                    style={{ fontSize: "1rem", border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)" }}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <label className="font-medium flex items-center gap-1" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
                    ★ Default template
                    <HelpTooltip text="The template every new meeting starts from, unless someone picks another by name when creating it. Only one template per district can hold this." />
                  </label>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={active.isDefault}
                    onClick={() => updateActive((t) => ({ ...t, isDefault: !t.isDefault }))}
                    className="relative inline-flex items-center rounded-full transition-colors focus:outline-none"
                    style={{
                      width: 44,
                      height: 24,
                      background: active.isDefault ? "var(--primary-600)" : "var(--border)",
                    }}
                  >
                    <span
                      className="inline-block rounded-full bg-white transition-transform shadow"
                      style={{ width: 18, height: 18, transform: active.isDefault ? "translateX(22px)" : "translateX(3px)" }}
                    />
                  </button>
                </div>
              </div>
            </div>
            <div
              className="px-5 py-3 flex items-center justify-end"
              style={{ borderTop: "1px solid var(--border-light)" }}
            >
              <button
                onClick={() => setEditTemplateModalOpen(false)}
                className="px-5 py-2.5 rounded-md font-semibold transition-opacity hover:opacity-90"
                style={{ background: "var(--primary-900)", color: "white", fontSize: "0.9375rem" }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete-template confirmation */}
      {active && deleteConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(0,0,0,0.5)" }}
          onClick={() => setDeleteConfirmOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl overflow-hidden"
            style={{ background: "var(--card)", boxShadow: "var(--shadow-lg)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-5" style={{ borderBottom: "1px solid var(--border-light)" }}>
              <h2
                className="font-semibold tracking-tight"
                style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "1.5rem" }}
              >
                Delete Template?
              </h2>
              <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1rem" }}>
                <strong>{active.name || "Untitled"}</strong> and all of its sections and items will be permanently removed. This cannot be undone.
              </p>
            </div>
            <div
              className="px-6 py-4 flex items-center justify-end gap-3"
              style={{ borderTop: "1px solid var(--border-light)" }}
            >
              <button
                onClick={() => setDeleteConfirmOpen(false)}
                className="px-5 py-2.5 rounded-md font-medium transition-colors"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.9375rem" }}
              >
                Cancel
              </button>
              <button
                onClick={() => { setDeleteConfirmOpen(false); deleteActiveTemplate(); }}
                className="px-5 py-2.5 rounded-md font-medium text-white transition-all duration-200 hover:shadow-md"
                style={{ background: "var(--danger)", fontSize: "0.9375rem" }}
              >
                Delete Template
              </button>
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}

