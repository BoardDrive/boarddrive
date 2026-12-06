"use client";

import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Link2, Loader2 } from "lucide-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { createApi } from "@/lib/api-client";
import { DEMO_SLUG } from "@/lib/demo/constants";
import { useTenantApiSlug } from "@/lib/use-tenant-api-prefix";
import type { Attachment } from "@/lib/types";
import { normalizeLinkInput } from "@/lib/attachments/url";

interface LinkAttachmentInputProps {
  meetingId: string;
  sectionId: string;
  itemId: string;
  sortOrder: number;
  onLinkAdded: (attachment: Attachment) => void;
  disabled?: boolean;
  compact?: boolean;
  /** See the matching prop on FileUpload. */
  variant?: "tile" | "row" | "icon" | "button";
  /** Stretch the "button" variant to fill its container — see FileUpload's identical prop. */
  fullWidth?: boolean;
  /** Nested dialog opened/closed — parent keeps sibling UI (e.g. a toolbar) visible. */
  onDialogOpenChange?: (open: boolean) => void;
  /** Override the icon-variant button classes (e.g. composer toolbar radius). */
  iconTriggerClassName?: string;
  /** Description toolbar passes false; Private note passes true. */
  defaultPrivate?: boolean;
}

const ROW_TRIGGER_CLASS =
  "w-full flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-transparent";
const ICON_TRIGGER_CLASS =
  "shrink-0 px-2 py-1 rounded transition-colors hover:bg-black/5 disabled:opacity-40 disabled:cursor-not-allowed";
/** Outlined, one-word — matches the item editor's other secondary buttons. */
const BUTTON_TRIGGER_CLASS =
  "inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-card";

export default function LinkAttachmentInput({
  meetingId,
  sectionId,
  itemId,
  sortOrder,
  onLinkAdded,
  disabled,
  compact,
  variant = "tile",
  fullWidth = false,
  onDialogOpenChange,
  iconTriggerClassName,
  defaultPrivate,
}: LinkAttachmentInputProps) {
  const tenantSlug = useTenantApiSlug();
  const isDemo = tenantSlug === DEMO_SLUG;
  const inactive = disabled || isDemo;
  const api = createApi(tenantSlug);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    onDialogOpenChange?.(open);
  }, [open, onDialogOpenChange]);

  const handleUrlBlur = () => {
    // Show people what will be saved: "www.example.com" becomes
    // "https://www.example.com" in the field rather than silently on submit.
    const normalized = normalizeLinkInput(url);
    if (normalized !== url) setUrl(normalized);
    if (normalized && !displayName) {
      try {
        const hostname = new URL(normalized).hostname.replace(/^www\./, "");
        setDisplayName(hostname);
      } catch {
        // Invalid URL, leave empty
      }
    }
  };

  const handleClose = () => {
    setOpen(false);
    setUrl("");
    setDisplayName("");
    setError("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const link = normalizeLinkInput(url);
    if (!link) return;
    setError("");
    setSubmitting(true);
    try {
      const name = displayName.trim() || link;
      const attachment = await api.attachments.create(meetingId, sectionId, itemId, {
        agendaItemId: itemId,
        fileName: name,
        description: name,
        mimeType: "text/html",
        fileSize: 0,
        driveFileId: "",
        sortOrder,
        url: link,
        isPrivate: defaultPrivate === true,
      });
      onLinkAdded(attachment);
      handleClose();
    } catch {
      setError("Failed to add link. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const boxStyle = { border: "2px dashed var(--border)", background: "var(--surface)" };

  const tryOpen = () => {
    if (inactive) return;
    setOpen(true);
  };

  return (
    <>
      {variant === "icon" ? (
        <button
          type="button"
          title="Add a link"
          onClick={tryOpen}
          disabled={inactive}
          className={iconTriggerClassName ?? ICON_TRIGGER_CLASS}
        >
          <svg className="w-4 h-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
          </svg>
        </button>
      ) : variant === "row" ? (
        <button
          type="button"
          onClick={tryOpen}
          disabled={inactive}
          className={ROW_TRIGGER_CLASS}
        >
          <svg className="w-4 h-4 shrink-0 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
          </svg>
          <span className="flex-1">Add a link</span>
        </button>
      ) : variant === "button" ? (
        <button
          type="button"
          title="Add a link"
          onClick={tryOpen}
          disabled={inactive}
          className={fullWidth ? `${BUTTON_TRIGGER_CLASS} w-full` : BUTTON_TRIGGER_CLASS}
        >
          <Link2 className="w-4 h-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          Link
        </button>
      ) : (
      <button
        type="button"
        onClick={tryOpen}
        disabled={inactive}
        className={compact
          ? "w-full h-full rounded-xl max-md:px-3 max-md:py-2 max-md:flex max-md:flex-row max-md:items-center max-md:justify-center max-md:gap-2 p-6 text-center transition-all duration-200 cursor-pointer flex flex-col items-center justify-center"
          : "w-full h-full rounded-xl p-6 text-center transition-all duration-200 cursor-pointer flex flex-col items-center justify-center"}
        style={{ ...boxStyle, opacity: inactive ? 0.6 : 1 }}
      >
        <svg className={compact ? "w-5 h-5 shrink-0 max-md:mx-0 md:w-8 md:h-8 md:mx-auto md:mb-2" : "w-8 h-8 mx-auto mb-2"} style={{ color: "var(--text-light)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
        </svg>
        <p style={{ color: "var(--text-muted)", fontSize: compact ? "0.8125rem" : "1rem" }} className={compact ? "max-md:truncate max-md:m-0" : undefined}>
          {compact ? <span className="max-md:inline md:hidden">Add link</span> : null}
          {compact ? <span className="hidden md:inline">Add link</span> : "Add link"}
        </p>
        <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }} className={compact ? "hidden md:block mt-1" : "mt-1"}>
          Attach an external URL
        </p>
      </button>
      )}

      {/* A real nested Radix Dialog (via DialogPrimitive directly, so the
          existing framer-motion enter/exit choreography is untouched) —
          Root/Portal always render; `forceMount` on Portal and Content lets
          AnimatePresence own actual mount/unmount timing instead of Radix's
          own internal Presence, while Radix still registers this Content on
          its shared focus-trap/layer stack. That's what makes the outer
          composer/wizard Dialog recognize this as "inside" instead of
          yanking focus back the instant the URL input is clicked. */}
      <DialogPrimitive.Root open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      <AnimatePresence>
        {open && (
          <DialogPrimitive.Portal forceMount>
          <motion.div
            key="link-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-6"
            style={{ background: "rgba(15, 23, 42, 0.45)", backdropFilter: "blur(2px)" }}
            onClick={(e) => { if (e.target === e.currentTarget) handleClose(); }}
          >
            <DialogPrimitive.Content asChild forceMount>
            <motion.div
              key="link-card"
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="rounded-2xl p-8 w-full outline-none"
              style={{
                background: "var(--card)",
                border: "1px solid var(--border-light)",
                boxShadow: "0 24px 48px -16px rgba(0,0,0,0.28)",
                maxWidth: 480,
              }}
            >
              <div className="flex items-center justify-between mb-6">
                <DialogPrimitive.Title asChild>
                <h2 className="font-bold" style={{ fontSize: "1.25rem", color: "var(--primary-900)", fontFamily: "var(--font-display)" }}>
                  Attach a link
                </h2>
                </DialogPrimitive.Title>
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-lg p-1 transition-colors"
                  style={{ color: "var(--text-light)" }}
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3">
                <input
                  // type="url" would make the browser refuse "www.example.com"
                  // before our code runs; we add the https:// ourselves.
                  type="text"
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onBlur={handleUrlBlur}
                  placeholder="https://www.example.com"
                  disabled={submitting}
                  autoFocus
                  className="w-full rounded-lg px-3 py-2 transition-colors"
                  style={{
                    border: "1px solid var(--border)",
                    background: "var(--surface)",
                    color: "var(--text)",
                    fontSize: "0.9375rem",
                  }}
                />
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Display name (optional)"
                  disabled={submitting}
                  className="w-full rounded-lg px-3 py-2 transition-colors"
                  style={{
                    border: "1px solid var(--border)",
                    background: "var(--surface)",
                    color: "var(--text)",
                    fontSize: "0.9375rem",
                  }}
                />
                {error && (
                  <p style={{ color: "var(--danger)", fontSize: "0.875rem" }}>{error}</p>
                )}
                <div className="flex gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleClose}
                    className="flex-1 px-4 py-2 rounded-lg font-medium transition-all duration-200"
                    style={{ background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text-muted)", fontSize: "0.875rem" }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || !url.trim()}
                    className="flex-1 px-4 py-2 rounded-lg font-medium text-white transition-all duration-200 disabled:opacity-50"
                    style={{ background: "var(--primary-900)", fontSize: "0.875rem" }}
                  >
                    {submitting && <Loader2 className="size-4 animate-spin" aria-hidden />}
                    {submitting ? "Adding..." : "Add link"}
                  </button>
                </div>
              </form>
            </motion.div>
            </DialogPrimitive.Content>
          </motion.div>
          </DialogPrimitive.Portal>
        )}
      </AnimatePresence>
      </DialogPrimitive.Root>
    </>
  );
}
