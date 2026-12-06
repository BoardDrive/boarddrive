"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import BoardDriveLoader from "@/components/boarddrive-loader";
import { useDownloadTasks } from "@/lib/download-context";
import { handoffTransformOrigin } from "@/lib/download-handoff";
import { cn } from "@/lib/utils";

interface PacketOptionsAttachment {
  id: string;
  fileName: string;
  fileSize: number;
  isPrivate: boolean;
  mergeable: boolean;
}

interface PacketOptionsItem {
  id: string;
  title: string;
  isPrivate: boolean;
  attachments: PacketOptionsAttachment[];
}

interface PacketOptionsSection {
  id: string;
  title: string;
  isPrivate: boolean;
  items: PacketOptionsItem[];
}

export interface PacketOptionsResponse {
  meeting: {
    id: string;
    title: string;
    date: string;
    time: string;
    location: string;
    type: string;
  };
  sections: PacketOptionsSection[];
}

interface BoardPacketOptionsModalProps {
  meetingId: string;
  prefix: string;
  onClose: () => void;
  onDownload: (
    url: string,
    opts?: {
      label?: string;
      files?: { name: string; size: number }[];
      deferTileEntrance?: boolean;
    },
  ) => void;
  /**
   * "board" (default) — full picker with layout choice, private files, and
   * default-include rules.
   * "public" — public-only files, layout choice still offered, starts with
   * zero selections so the user opts in to each attachment.
   */
  mode?: "board" | "public";
  prefetchedData?: PacketOptionsResponse;
}

const MAX_INCLUDED_BYTES = 10 * 1024 * 1024;
/** Must match `.modal-handoff-shrink-inner` duration in globals.css */
const MODAL_HANDOFF_MS = 350;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Flat record of every attachment with the section/item context the modal
// needs for grouping, default-selection rules, and public/private
// categorization. Built once per options payload.
interface FlatAttachment {
  attachment: PacketOptionsAttachment;
  section: PacketOptionsSection;
  item: PacketOptionsItem;
  // Derived: counts as "private" in the modal if any of section / item /
  // attachment is private. Mirrors how the publish modal groups files.
  isPrivate: boolean;
  // True when the attachment passes the default-include rules: mergeable,
  // not in a private section, and ≤ 10 MB.
  defaultChecked: boolean;
}

function flattenOptions(options: PacketOptionsResponse): FlatAttachment[] {
  const flat: FlatAttachment[] = [];
  for (const section of options.sections) {
    for (const item of section.items) {
      for (const attachment of item.attachments) {
        const isPrivate = section.isPrivate || item.isPrivate || attachment.isPrivate;
        const defaultChecked =
          attachment.mergeable &&
          !section.isPrivate &&
          attachment.fileSize <= MAX_INCLUDED_BYTES;
        flat.push({ attachment, section, item, isPrivate, defaultChecked });
      }
    }
  }
  return flat;
}

export default function BoardPacketOptionsModal({
  meetingId,
  prefix,
  onClose,
  onDownload,
  mode = "board",
  prefetchedData,
}: BoardPacketOptionsModalProps) {
  const isPublicMode = mode === "public";
  const { beginTileEntrance } = useDownloadTasks();
  const [loading, setLoading] = useState(prefetchedData == null);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<PacketOptionsResponse | null>(prefetchedData ?? null);
  const [exiting, setExiting] = useState(false);
  const shrinkRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<"appended" | "interleaved">("appended");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => {
    if (!prefetchedData || isPublicMode) return new Set<string>();
    const flat = flattenOptions(prefetchedData);
    const initial = new Set<string>();
    for (const f of flat) {
      if (f.defaultChecked) initial.add(f.attachment.id);
    }
    return initial;
  });
  const [activeFileList, setActiveFileList] = useState<"public" | "private">("public");

  useEffect(() => {
    if (prefetchedData != null) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/packet/options`);
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          if (!cancelled) setError(body.error || "Failed to load packet options");
          return;
        }
        const data: PacketOptionsResponse = await res.json();
        if (cancelled) return;
        // Public mode: zero pre-selected — user opts in. Board mode: keep the
        // existing default-include rules (mergeable, public-section, ≤10MB).
        const initial = new Set<string>();
        if (!isPublicMode) {
          const flat = flattenOptions(data);
          for (const f of flat) {
            if (f.defaultChecked) initial.add(f.attachment.id);
          }
        }
        setOptions(data);
        setSelectedIds(initial);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [meetingId, prefix, isPublicMode, prefetchedData]);

  const flat = useMemo(() => (options ? flattenOptions(options) : []), [options]);
  const publicFiles = useMemo(() => flat.filter((f) => !f.isPrivate), [flat]);
  const privateFiles = useMemo(() => flat.filter((f) => f.isPrivate), [flat]);
  const totalSelected = useMemo(
    () => flat.filter((f) => selectedIds.has(f.attachment.id)).length,
    [flat, selectedIds],
  );
  const publicSelected = useMemo(
    () => publicFiles.filter((f) => selectedIds.has(f.attachment.id)).length,
    [publicFiles, selectedIds],
  );
  const privateSelected = useMemo(
    () => privateFiles.filter((f) => selectedIds.has(f.attachment.id)).length,
    [privateFiles, selectedIds],
  );

  // Build the section → item tree for the active tab so the renderer
  // doesn't re-walk on every state change.
  const sectionTree = useMemo(() => {
    if (!options) return [];
    return options.sections
      .map((section) => ({
        section,
        items: section.items
          .map((item) => ({
            item,
            attachments: item.attachments.filter((a) => {
              const f = flat.find((x) => x.attachment.id === a.id);
              if (!f) return false;
              return activeFileList === "public" ? !f.isPrivate : f.isPrivate;
            }),
          }))
          .filter((row) => row.attachments.length > 0),
      }))
      .filter((row) => row.items.length > 0);
  }, [options, flat, activeFileList]);

  function toggle(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function setListSelection(list: "public" | "private", checked: boolean) {
    const target = list === "public" ? publicFiles : privateFiles;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const f of target) {
        if (!f.attachment.mergeable) continue;
        if (checked) next.add(f.attachment.id);
        else next.delete(f.attachment.id);
      }
      return next;
    });
  }

  function handleDownload() {
    if (!options) return;
    // Excluded = every attachment NOT selected. Non-mergeable attachments
    // never get sent (they can't be merged anyway), and excluded ones are
    // dropped from the agenda's mini-TOC.
    const excluded: string[] = [];
    // Collect the mergeable, selected files (name + size) so the sidebar tile
    // can scroll through them as the packet builds, paced by file size.
    const files: { name: string; size: number }[] = [];
    for (const f of flat) {
      if (!selectedIds.has(f.attachment.id)) {
        excluded.push(f.attachment.id);
      } else if (f.attachment.mergeable) {
        files.push({ name: f.attachment.fileName, size: f.attachment.fileSize });
      }
    }
    const params = new URLSearchParams();
    params.set("layout", layout);
    if (isPublicMode) params.set("version", "public");
    if (excluded.length > 0) params.set("exclude", excluded.join(","));
    onDownload(`${prefix}/api/meetings/${meetingId}/packet?${params.toString()}`, {
      label: isPublicMode ? "Public Packet" : "Board Packet",
      files,
      deferTileEntrance: true,
    });
    setExiting(true);
  }

  // Close after shrink — don't rely on animationend (Tailwind transform utilities
  // on DialogContent fight keyframed transforms).
  useLayoutEffect(() => {
    if (!exiting || !shrinkRef.current) return;
    const origin = handoffTransformOrigin(shrinkRef.current);
    if (origin) shrinkRef.current.style.transformOrigin = origin;
  }, [exiting]);

  useEffect(() => {
    if (!exiting) return;
    const timer = setTimeout(() => {
      beginTileEntrance();
      onClose();
      setExiting(false);
    }, MODAL_HANDOFF_MS);
    return () => clearTimeout(timer);
  }, [exiting, beginTileEntrance, onClose]);

  const meeting = options?.meeting;

  return (
    <Dialog open={true} onOpenChange={(v) => !v && !exiting && onClose()}>
      <DialogContent
        className={cn(
          "max-w-6xl border-0 bg-transparent p-0 shadow-none overflow-visible",
          exiting && "pointer-events-none",
        )}
        style={{ background: "transparent" }}
        overlayClassName={exiting ? "modal-handoff-overlay-fade" : undefined}
      >
        <div
          ref={shrinkRef}
          className={cn(
            "overflow-hidden rounded-2xl shadow-lg",
            exiting && "modal-handoff-shrink-inner",
          )}
          style={{ background: "var(--card)" }}
        >
        {/* Header */}
        <div
          className="px-6 py-5"
          style={{ borderBottom: "1px solid var(--border-light)" }}
        >
          <DialogTitle
            className="font-semibold tracking-tight"
            style={{
              fontFamily: "var(--font-display)",
              color: "var(--primary-900)",
              fontSize: "1.5rem",
            }}
          >
            {isPublicMode ? "Print Public Packet" : "Print Board Packet"}
          </DialogTitle>
          <DialogDescription
            className="mt-1"
            style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}
          >
            {isPublicMode
              ? "Choose layout and pick which public attachments to include in the packet PDF."
              : "Choose layout and pick which attachments to include in the packet PDF."}
          </DialogDescription>
        </div>

        {/* Body */}
        <div className="flex gap-0" style={{ height: "620px" }}>
          {/* Left column */}
          <div
            className="flex flex-col gap-4 p-6 overflow-hidden"
            style={{
              width: "36%",
              minWidth: 0,
              flexShrink: 0,
              borderRight: "1px solid var(--border-light)",
            }}
          >
            {/* Meeting details */}
            <div className="rounded-lg p-4" style={{ background: "var(--surface)" }}>
              {meeting ? (
                <div className="space-y-2.5" style={{ fontSize: "1rem" }}>
                  {[
                    {
                      label: "Date",
                      value: new Date(meeting.date + "T00:00:00").toLocaleDateString(
                        "en-US",
                        { weekday: "long", month: "long", day: "numeric", year: "numeric" },
                      ),
                    },
                    { label: "Time", value: meeting.time },
                    { label: "Location", value: meeting.location },
                  ].map(({ label, value }) => (
                    <div key={label} className="flex gap-2 overflow-hidden">
                      <span
                        className="font-semibold shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {label}:
                      </span>
                      <span
                        className="overflow-hidden text-ellipsis whitespace-nowrap"
                        style={{ color: "var(--text)" }}
                      >
                        {value || "—"}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ color: "var(--text-muted)", fontSize: "1rem" }}>
                  {loading ? "Loading meeting…" : "—"}
                </div>
              )}
            </div>

            {/* Layout choice */}
            <div className="space-y-2">
              <div
                className="font-semibold"
                style={{ color: "var(--text)", fontSize: "0.9375rem" }}
              >
                Attachment layout
              </div>
              {[
                {
                  value: "appended" as const,
                  label: "Attachments at end",
                  desc: "All attachments grouped after the agenda.",
                },
                {
                  value: "interleaved" as const,
                  label: "In between items",
                  desc: "Each item's attachments follow the item.",
                },
              ].map((opt) => {
                const active = layout === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setLayout(opt.value)}
                    className="w-full text-left rounded-lg p-3 transition-colors"
                    style={{
                      background: active ? "var(--primary-50, #eff6ff)" : "var(--surface)",
                      border: `1px solid ${active ? "var(--primary-700)" : "var(--border)"}`,
                    }}
                  >
                    <div className="flex items-start gap-2">
                      <div
                        className="mt-0.5 shrink-0 rounded-full"
                        style={{
                          width: 14,
                          height: 14,
                          border: `2px solid ${active ? "var(--primary-700)" : "var(--border)"}`,
                          background: active ? "var(--primary-700)" : "transparent",
                          boxShadow: active ? "inset 0 0 0 2px var(--card)" : undefined,
                        }}
                      />
                      <div>
                        <div
                          style={{
                            color: active ? "var(--primary-900)" : "var(--text)",
                            fontSize: "1rem",
                            fontWeight: 500,
                          }}
                        >
                          {opt.label}
                        </div>
                        <div
                          style={{
                            color: "var(--text-muted)",
                            fontSize: "0.875rem",
                            marginTop: 2,
                          }}
                        >
                          {opt.desc}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Counters / tabs */}
            <div className="mt-auto">
              <div
                className="font-semibold mb-2"
                style={{ color: "var(--text)", fontSize: "0.9375rem" }}
              >
                {`Attachments to print: ${totalSelected}`}
              </div>
            <div className={isPublicMode ? "grid grid-cols-1 gap-3" : "grid grid-cols-2 gap-3"}>
              <button
                type="button"
                onClick={() => setActiveFileList("public")}
                className="rounded-lg py-3 text-center transition-colors"
                style={{
                  background:
                    activeFileList === "public"
                      ? "var(--success-bg, #dcfce7)"
                      : "var(--surface)",
                  border: `1px solid ${
                    activeFileList === "public" ? "var(--success)" : "var(--border)"
                  }`,
                }}
              >
                <div
                  className="font-semibold"
                  style={{
                    color:
                      activeFileList === "public"
                        ? "var(--success)"
                        : "var(--primary-900)",
                    fontSize: "1.75rem",
                  }}
                >
                  {publicSelected}
                  <span
                    style={{
                      color: "var(--text-light)",
                      fontSize: "1.125rem",
                      fontWeight: 400,
                    }}
                  >
                    /{publicFiles.length}
                  </span>
                </div>
                <div
                  style={{
                    color:
                      activeFileList === "public"
                        ? "var(--success)"
                        : "var(--text-light)",
                    fontSize: "0.9375rem",
                  }}
                >
                  Public Files
                </div>
              </button>
              {!isPublicMode && (
              <button
                type="button"
                onClick={() => setActiveFileList("private")}
                className="rounded-lg py-3 text-center transition-colors"
                style={{
                  background:
                    activeFileList === "private"
                      ? "var(--private-bg)"
                      : "var(--surface)",
                  border: `1px solid ${
                    activeFileList === "private" ? "var(--private)" : "var(--border)"
                  }`,
                }}
              >
                <div
                  className="font-semibold"
                  style={{
                    color:
                      activeFileList === "private"
                        ? "var(--danger)"
                        : "var(--primary-900)",
                    fontSize: "1.75rem",
                  }}
                >
                  {privateSelected}
                  <span
                    style={{
                      color: "var(--text-light)",
                      fontSize: "1.125rem",
                      fontWeight: 400,
                    }}
                  >
                    /{privateFiles.length}
                  </span>
                </div>
                <div
                  style={{
                    color:
                      activeFileList === "private"
                        ? "var(--danger)"
                        : "var(--text-light)",
                    fontSize: "0.9375rem",
                  }}
                >
                  Private Files
                </div>
              </button>
              )}
            </div>
            </div>
          </div>

          {/* Right column: file list */}
          <div className="flex flex-col flex-1 overflow-hidden p-6">
            {(() => {
              const accent =
                activeFileList === "public" ? "var(--success)" : "var(--danger)";
              const label = activeFileList === "public" ? "Public Files" : "Private Files";
              const total =
                activeFileList === "public" ? publicFiles.length : privateFiles.length;
              const selected =
                activeFileList === "public" ? publicSelected : privateSelected;
              return (
                <>
                  <div
                    className="flex items-center justify-between mb-3 shrink-0"
                    style={{ fontSize: "1rem" }}
                  >
                    <div className="font-semibold" style={{ color: accent }}>
                      {label} — {selected} of {total} selected
                    </div>
                    {total > 0 ? (
                      <div className="flex gap-3">
                        <button
                          type="button"
                          onClick={() => setListSelection(activeFileList, true)}
                          style={{
                            color: "var(--primary-700)",
                            fontSize: "0.9375rem",
                          }}
                        >
                          Select all
                        </button>
                        <button
                          type="button"
                          onClick={() => setListSelection(activeFileList, false)}
                          style={{
                            color: "var(--text-muted)",
                            fontSize: "0.9375rem",
                          }}
                        >
                          Clear
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <div
                    className="packet-scroll"
                    style={{
                      overflowY: "scroll",
                      flex: 1,
                      paddingRight: 16,
                      scrollbarGutter: "stable",
                    }}
                  >
                    {loading ? (
                      <div
                        className="flex flex-col items-center justify-center gap-3"
                        style={{ minHeight: 240, color: "var(--text-muted)" }}
                      >
                        <BoardDriveLoader size={48} className="text-[var(--primary-700)]" />
                        <p style={{ fontSize: "1rem" }}>Loading attachments…</p>
                      </div>
                    ) : error ? (
                      <p style={{ color: "var(--danger)", fontSize: "1rem" }}>
                        {error}
                      </p>
                    ) : sectionTree.length === 0 ? (
                      <p style={{ color: "var(--text-muted)", fontSize: "1rem" }}>
                        {`No ${activeFileList} files.`}
                      </p>
                    ) : (
                      sectionTree.map((row) => (
                        <div key={row.section.id} className="mb-4">
                          <div
                            className="font-semibold mb-1.5"
                            style={{ fontSize: "0.9375rem", color: "var(--text)" }}
                          >
                            {row.section.title}
                            {row.section.isPrivate ? (
                              <span
                                className="ml-2"
                                style={{
                                  fontSize: "0.75rem",
                                  color: "var(--danger)",
                                  fontWeight: 500,
                                }}
                              >
                                PRIVATE SECTION
                              </span>
                            ) : null}
                          </div>
                          {row.items.map((itemRow) => (
                            <div key={itemRow.item.id} className="mb-2">
                              <div
                                className="truncate mb-1"
                                style={{
                                  fontSize: "0.9375rem",
                                  color: "var(--text)",
                                  fontWeight: 500,
                                }}
                              >
                                {itemRow.item.title || "(untitled)"}
                              </div>
                              {itemRow.attachments.map((a) => {
                                const isChecked = selectedIds.has(a.id);
                                const tooBig = a.fileSize > MAX_INCLUDED_BYTES;
                                const disabled = !a.mergeable;
                                return (
                                  <label
                                    key={a.id}
                                    className="flex items-center gap-2 pl-3 py-1.5"
                                    style={{
                                      borderBottom: "1px solid var(--border-light)",
                                      cursor: disabled ? "not-allowed" : "pointer",
                                      opacity: disabled ? 0.5 : 1,
                                    }}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      disabled={disabled}
                                      onChange={() => toggle(a.id)}
                                      className="shrink-0"
                                      style={{ width: 16, height: 16 }}
                                    />
                                    <span
                                      className="truncate flex-1"
                                      style={{
                                        fontSize: "0.9375rem",
                                        color: "var(--text-muted)",
                                      }}
                                    >
                                      {a.fileName || "(unnamed)"}
                                    </span>
                                    <span
                                      className="shrink-0"
                                      style={{
                                        fontSize: "0.875rem",
                                        color: tooBig ? "var(--warning)" : "var(--text-light)",
                                      }}
                                    >
                                      {formatFileSize(a.fileSize)}
                                    </span>
                                    {!a.mergeable ? (
                                      <span
                                        className="shrink-0"
                                        style={{
                                          fontSize: "0.75rem",
                                          color: "var(--text-light)",
                                          fontStyle: "italic",
                                        }}
                                      >
                                        not a PDF
                                      </span>
                                    ) : null}
                                  </label>
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      ))
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>

        {/* Actions */}
        <div
          className="px-6 py-4 flex items-center justify-end gap-3"
          style={{ borderTop: "1px solid var(--border-light)" }}
        >
          <button
            onClick={onClose}
            disabled={exiting}
            className="px-5 py-2.5 rounded-lg font-medium transition-colors"
            style={{
              background: "var(--surface)",
              color: "var(--text-muted)",
              border: "1px solid var(--border)",
              fontSize: "0.875rem",
            }}
          >
            Cancel
          </button>
          <button
            onClick={handleDownload}
            disabled={loading || !!error || !options || exiting}
            className="px-5 py-2.5 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md disabled:opacity-50"
            style={{
              background: "var(--primary-700)",
              fontSize: "0.875rem",
            }}
          >
            {isPublicMode ? "Download Public Packet" : "Download Packet"}
          </button>
        </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
