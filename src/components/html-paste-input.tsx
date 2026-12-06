"use client";

import { useState, useCallback, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Code2, Loader2 } from "lucide-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { createApi } from "@/lib/api-client";
import { DEMO_SLUG } from "@/lib/demo/constants";
import { useTenantApiSlug } from "@/lib/use-tenant-api-prefix";
import type { Attachment } from "@/lib/types";
import { HTML_PASTE_MIME } from "@/lib/types";
import { HTML_PASTE_MAX_BYTES } from "@/lib/html-paste-limits";

interface HtmlPasteInputProps {
  meetingId: string;
  sectionId: string;
  itemId: string;
  sortOrder: number;
  onPasteAdded: (attachment: Attachment) => void;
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
  /** Description toolbar passes false; Private note passes true. Matches the
   *  identical prop on FileUpload / DrivePickerUpload / LinkAttachmentInput. */
  defaultPrivate?: boolean;
}

const ROW_TRIGGER_CLASS =
  "w-full flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-transparent";
const ICON_TRIGGER_CLASS =
  "shrink-0 px-2 py-1 rounded transition-colors hover:bg-black/5 disabled:opacity-40 disabled:cursor-not-allowed";
/** Outlined, one-word — matches the item editor's other secondary buttons. */
const BUTTON_TRIGGER_CLASS =
  "inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-card";

const FULL_PROMPT = `Create a self-contained HTML file for embedding in a board meeting agenda viewer.

Requirements:
- Use only vanilla HTML, CSS, and JavaScript — no React, Vue, JSX, or build tools
- Load chart libraries (Chart.js, D3.js, or Plotly) from a CDN using <script src="..."> tags
- Embed all data inline — no fetch() calls or external APIs
- Write a complete <html> document with <head> and <body> tags
- Use responsive CSS (percentage widths, max-width) so it adapts to the viewer
- Default background should be white (#fff) with readable dark text
- Keep the total file size under 200 KB`;

function PromptTips() {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const copy = useCallback(() => {
    navigator.clipboard.writeText(FULL_PROMPT).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  }, []);

  return (
    <div
      className="rounded-xl flex-shrink-0"
      style={{ border: "1px solid var(--border-light)", background: "var(--surface)" }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-2 px-4 py-3 text-left"
      >
        <svg className="w-4 h-4 flex-shrink-0" style={{ color: "var(--accent-500, #10b981)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09Z" />
        </svg>
        <span className="font-medium flex-1" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
          Prompt tips for Gemini / ChatGPT
        </span>
        <svg
          className="w-4 h-4 flex-shrink-0 transition-transform duration-200"
          style={{ color: "var(--text-light)", transform: expanded ? "rotate(180deg)" : "rotate(0deg)" }}
          fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
        </svg>
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            style={{ overflow: "hidden" }}
          >
            <div className="px-4 pb-4 space-y-3">
              <p style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
                Copy this prompt and paste it into your AI tool before describing your chart or data.
              </p>
              <pre
                className="rounded-lg px-3 py-3 text-xs whitespace-pre-wrap"
                style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--text-muted)", fontFamily: "var(--font-mono, monospace)", lineHeight: 1.6 }}
              >
                {FULL_PROMPT}
              </pre>
              <button
                type="button"
                onClick={copy}
                className="flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-all duration-150 w-full justify-center"
                style={{
                  border: "1px solid var(--border)",
                  background: copied ? "var(--accent-50, #ecfdf5)" : "var(--card)",
                  color: copied ? "var(--accent-700, #047857)" : "var(--text-muted)",
                  fontSize: "0.875rem",
                }}
              >
                {copied ? (
                  <>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                    </svg>
                    Copied!
                  </>
                ) : (
                  <>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15.666 3.888A2.25 2.25 0 0 0 13.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 0 1-.75.75H9a.75.75 0 0 1-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 0 1-2.25 2.25H6.75A2.25 2.25 0 0 1 4.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 0 1 1.927-.184" />
                    </svg>
                    Copy prompt
                  </>
                )}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function HtmlPasteInput({
  meetingId,
  sectionId,
  itemId,
  sortOrder,
  onPasteAdded,
  disabled,
  compact,
  variant = "tile",
  fullWidth = false,
  onDialogOpenChange,
  iconTriggerClassName,
  defaultPrivate,
}: HtmlPasteInputProps) {
  const tenantSlug = useTenantApiSlug();
  const isDemo = tenantSlug === DEMO_SLUG;
  const inactive = disabled || isDemo;
  const api = createApi(tenantSlug);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"code" | "preview">("code");
  const [displayName, setDisplayName] = useState("");
  const [html, setHtml] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    onDialogOpenChange?.(open);
  }, [open, onDialogOpenChange]);

  const byteLength = new Blob([html]).size;
  const tooLarge = byteLength > HTML_PASTE_MAX_BYTES;

  const handleClose = () => {
    setOpen(false);
    setTab("code");
    setHtml("");
    setDisplayName("");
    setError("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!html.trim() || tooLarge) return;
    setError("");
    setSubmitting(true);
    try {
      const name = displayName.trim() || "HTML snippet";
      const attachment = await api.attachments.create(meetingId, sectionId, itemId, {
        agendaItemId: itemId,
        fileName: name,
        mimeType: HTML_PASTE_MIME,
        fileSize: byteLength,
        driveFileId: "",
        sortOrder,
        htmlContent: html,
        isPrivate: defaultPrivate === true,
      });
      onPasteAdded(attachment);
      handleClose();
    } catch {
      setError("Failed to add HTML snippet. Please try again.");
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
          title="Add HTML snippet"
          onClick={tryOpen}
          disabled={inactive}
          className={iconTriggerClassName ?? ICON_TRIGGER_CLASS}
        >
          <svg className="w-4 h-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M17.25 6.75 22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3-4.5 16.5" />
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
            <path strokeLinecap="round" strokeLinejoin="round" d="M17.25 6.75 22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3-4.5 16.5" />
          </svg>
          <span className="flex-1">Paste content</span>
        </button>
      ) : variant === "button" ? (
        <button
          type="button"
          title="Add HTML snippet"
          onClick={tryOpen}
          disabled={inactive}
          className={fullWidth ? `${BUTTON_TRIGGER_CLASS} w-full` : BUTTON_TRIGGER_CLASS}
        >
          <Code2 className="w-4 h-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          HTML
        </button>
      ) : (
      <div className="relative h-full">
        <button
          type="button"
          onClick={tryOpen}
          disabled={inactive}
          className={compact
            ? "w-full h-full rounded-xl max-md:px-3 max-md:py-2 max-md:flex max-md:flex-row max-md:items-center max-md:justify-center max-md:gap-2 p-6 text-center transition-all duration-200 cursor-pointer flex flex-col items-center justify-center"
            : "w-full h-full rounded-xl p-6 text-center transition-all duration-200 cursor-pointer flex flex-col items-center justify-center"}
          style={{ ...boxStyle, opacity: inactive ? 0.55 : 1 }}
        >
          <svg className={compact ? "w-5 h-5 shrink-0 max-md:mx-0 md:w-8 md:h-8 md:mx-auto md:mb-2" : "w-8 h-8 mx-auto mb-2"} style={{ color: "var(--text-light)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M17.25 6.75 22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3-4.5 16.5" />
          </svg>
          <p style={{ color: "var(--text-muted)", fontSize: compact ? "0.8125rem" : "1rem" }} className={compact ? "max-md:truncate max-md:m-0" : undefined}>
            {compact ? <span className="max-md:inline md:hidden">HTML snippet</span> : null}
            {compact ? <span className="hidden md:inline">Add HTML snippet</span> : "Add HTML snippet"}
          </p>
          <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }} className={compact ? "hidden md:block mt-1" : "mt-1"}>
            Charts or infographics · board only
          </p>
        </button>
      </div>
      )}

      {/* A real nested Radix Dialog (via DialogPrimitive directly, so the
          existing framer-motion enter/exit choreography is untouched) — see
          the matching comment in link-attachment-input.tsx for why
          `forceMount` on Portal/Content is what fixes the outer
          composer/wizard Dialog's focus trap. */}
      <DialogPrimitive.Root open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      <AnimatePresence>
        {open && (
          <DialogPrimitive.Portal forceMount>
          <motion.div
            key="html-backdrop"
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
              key="html-card"
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="rounded-2xl w-full flex flex-col outline-none"
              style={{
                background: "var(--card)",
                border: "1px solid var(--border-light)",
                boxShadow: "0 24px 48px -16px rgba(0,0,0,0.28)",
                maxWidth: 1066,
                height: "min(780px, calc(100vh - 3rem))",
              }}
            >
              {/* Header */}
              <div className="flex items-center justify-between px-8 pt-7 pb-4 flex-shrink-0">
                <DialogPrimitive.Title asChild>
                <h2 className="font-bold" style={{ fontSize: "1.25rem", color: "var(--primary-900)", fontFamily: "var(--font-display)" }}>
                  Add HTML snippet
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

              {/* Tabs */}
              <div className="flex items-center gap-1 px-8 pb-3 flex-shrink-0">
                {(["code", "preview"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTab(t)}
                    className="px-4 py-1.5 rounded-lg text-sm font-medium transition-all duration-150"
                    style={{
                      background: tab === t ? "var(--primary-900)" : "transparent",
                      color: tab === t ? "#fff" : "var(--text-muted)",
                      fontSize: "0.875rem",
                    }}
                  >
                    {t === "code" ? "Code" : "Preview"}
                  </button>
                ))}
                {html && (
                  <span
                    className="ml-auto tabular-nums"
                    style={{ color: tooLarge ? "var(--danger)" : "var(--text-light)", fontSize: "0.75rem" }}
                  >
                    {(byteLength / 1024).toFixed(1)} KB
                    {tooLarge && ` — exceeds ${(HTML_PASTE_MAX_BYTES / 1024).toFixed(0)} KB limit`}
                  </span>
                )}
              </div>

              {/* Body */}
              <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 px-8 pb-7 gap-3">
                {tab === "code" && <PromptTips />}

                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Display name (optional)"
                  disabled={submitting}
                  className="w-full rounded-lg px-3 py-2 transition-colors flex-shrink-0"
                  style={{
                    border: "1px solid var(--border)",
                    background: "var(--surface)",
                    color: "var(--text)",
                    fontSize: "0.9375rem",
                  }}
                />

                <div className="flex-1 min-h-0 relative">
                  {tab === "code" ? (
                    <textarea
                      value={html}
                      onChange={(e) => setHtml(e.target.value)}
                      placeholder="<html>...</html>"
                      disabled={submitting}
                      spellCheck={false}
                      className="w-full h-full rounded-lg px-3 py-2 transition-colors font-mono resize-none"
                      style={{
                        border: "1px solid var(--border)",
                        background: "var(--surface)",
                        color: "var(--text)",
                        fontSize: "0.8125rem",
                      }}
                    />
                  ) : (
                    <div
                      className="w-full h-full rounded-lg overflow-hidden"
                      style={{ border: "1px solid var(--border)", background: "#fff" }}
                    >
                      {html.trim() ? (
                        <iframe
                          srcDoc={html}
                          sandbox="allow-scripts"
                          title="HTML preview"
                          className="w-full h-full"
                          style={{ border: "none" }}
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <p style={{ color: "var(--text-light)", fontSize: "0.9375rem" }}>
                            Paste HTML in the Code tab to see a preview.
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {error && (
                  <p className="flex-shrink-0" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>{error}</p>
                )}

                <div className="flex gap-3 flex-shrink-0">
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
                    disabled={submitting || !html.trim() || tooLarge}
                    className="flex-1 px-4 py-2 rounded-lg font-medium text-white transition-all duration-200 disabled:opacity-50"
                    style={{ background: "var(--primary-900)", fontSize: "0.875rem" }}
                  >
                    {submitting && <Loader2 className="size-4 animate-spin" aria-hidden />}
                    {submitting ? "Adding..." : "Add HTML"}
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
