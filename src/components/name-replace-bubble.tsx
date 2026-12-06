"use client";

/**
 * "Replace with name" — the bubble over a selection in a minutes field.
 *
 * Opens on any text selection, including the one a click on an underlined
 * placeholder makes (see tiptap-name-nudge.ts). Collapsed it is one button;
 * opened it is two equal columns:
 *
 *   left   She / He / They, then the people picked most recently
 *   right  a filter box, then every speaker by group
 *
 * Each person is one line of tiles: how they appear in minutes (dark blue),
 * last name only, and "Mr./Ms. Lastname" when Settings gives them a gender.
 * Picking a tile writes it over the selection. The keyboard never leaves the
 * filter box: ↑↓ move between lines (pronouns, recent, then the list), ←→
 * between a line's tiles, Enter picks; the tile under the cursor is light blue.
 *
 * Centered under the selection, so the line between the columns sits under
 * the word being replaced; when that would run off screen it slides over.
 *
 * It is rendered into a layer of its own at the end of the page (or of the
 * fullscreen dialog), not beside the editor: every minutes field sits in a
 * rounded, overflow-hidden frame inside a card, which cut the picker off at
 * the field's edge and let the next card paint over it.
 *
 * Its own plugin key: the mobile toolbar mounts a Link bubble on the same
 * editor, and two bubbles sharing the default key would fight over one
 * plugin slot. That one sits above the selection; this one sits below.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { UserRoundPen } from "lucide-react";
import { useRole } from "@/lib/role-context";
import { cn } from "@/lib/utils";
import {
  pronounOptions,
  speakerNameOptions,
  type MinutesSpeaker,
  type SpeakerGroup,
} from "@/lib/minutes-speakers";

const GROUP_LABELS: Record<SpeakerGroup, string> = {
  board: "Board",
  admin: "Administrators",
  other: "Other speakers",
};

// The Draft Minutes card's own button language (its Replace / Append / Copy
// row, FLASH_BUTTON in ai-minute-maker-output.tsx): rounded-md tiles on a
// light tint, not pills — a size down so one person's forms fit one line.
// A person's main label takes the primary fill of the card's section-number
// badge; the tile under the keyboard (or mouse) is light blue.
const TILE = "inline-flex h-7 items-center rounded-md px-2 text-[0.8125rem] font-medium transition-colors";
const TILE_MAIN = "bg-primary-700 text-white";
const TILE_OTHER = "shrink-0 bg-[rgba(0,0,0,0.06)] text-text";
const TILE_ACTIVE = "bg-primary-200 text-primary-900";

/** One line of tiles. `speakerId` is null on the pronoun line. */
interface Line {
  key: string;
  speakerId: string | null;
  tiles: string[];
}

const HEADING = "px-3 pb-1 pt-3 font-semibold uppercase tracking-wider";

const PLUGIN_KEY = "nameReplaceBubble";

// Floating UI's own defaults, stated once: a new object each render would
// re-send the options to the plugin on every render.
const FLOATING_OPTIONS = { placement: "bottom", offset: 8, shift: { padding: 16, crossAxis: true } } as const;

export default function NameReplaceBubble({
  editor,
  speakers,
  loaded,
  recent,
  onUsed,
}: {
  editor: Editor;
  speakers: MinutesSpeaker[];
  loaded: boolean;
  /** Speaker ids picked most recently, newest first. */
  recent: string[];
  onUsed: (id: string) => void;
}) {
  const { tenantSlug } = useRole();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Replacing text that starts with a capital ("A member asked") offers
  // "She", not "she". Read from the range captured when the list opened.
  const [capitalize, setCapitalize] = useState(false);
  // [line, tile] under the keyboard cursor.
  const [active, setActive] = useState<[number, number]>([0, 0]);
  // The range being replaced, captured when the list opens: focus moves to
  // the filter box, and the replacement must land where the selection was.
  const rangeRef = useRef<{ from: number; to: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // A new selection starts collapsed again.
  useEffect(() => {
    const onSelection = () => {
      const { from, to } = editor.state.selection;
      const r = rangeRef.current;
      if (r && (r.from !== from || r.to !== to)) {
        setOpen(false);
        rangeRef.current = null;
      }
    };
    editor.on("selectionUpdate", onSelection);
    return () => {
      editor.off("selectionUpdate", onSelection);
    };
  }, [editor]);

  const recentSpeakers = useMemo(() => {
    const byId = new Map(speakers.map((s) => [s.id, s]));
    return recent.flatMap((id) => byId.get(id) ?? []);
  }, [speakers, recent]);

  // The right column is the whole list — it is what the filter searches — so
  // a recent speaker appears there too.
  const directory = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return speakers;
    return speakers.filter((s) => s.label.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));
  }, [speakers, query]);

  // Every line in keyboard order: pronouns, recent, then the list.
  const lines = useMemo<Line[]>(
    () => [
      { key: "pronouns", speakerId: null, tiles: pronounOptions(capitalize) },
      ...recentSpeakers.map((s) => ({ key: `recent:${s.id}`, speakerId: s.id, tiles: speakerNameOptions(s) })),
      ...directory.map((s) => ({ key: `all:${s.id}`, speakerId: s.id, tiles: speakerNameOptions(s) })),
    ],
    [capitalize, recentSpeakers, directory]
  );
  const directoryStart = 1 + recentSpeakers.length;

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // The plugin places the bubble only when the selection moves. Opening it
  // grows it from one button to two columns, and a centered bubble's left
  // edge depends on its width, so ask for a new position.
  useEffect(() => {
    if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(PLUGIN_KEY, "updatePosition"));
  }, [editor, open, directory.length]);

  // The layer the bubble renders into, made on first show. One per bubble,
  // not document.body itself: the plugin keeps the bubble open when focus
  // moves anywhere inside the bubble's parent, and with body as the parent
  // that would be anywhere at all — tabbing into another field would leave
  // this one's picker up. Inside the fullscreen editor it goes into the
  // dialog instead, since the dialog blocks clicks and focus outside itself.
  const layerRef = useRef<HTMLDivElement | null>(null);
  const appendTo = useCallback(() => {
    const host = (editor.view.dom.closest("[role='dialog']") as HTMLElement | null) ?? document.body;
    let layer = layerRef.current;
    if (!layer) {
      layer = document.createElement("div");
      layer.dataset.nameReplaceLayer = "";
      layerRef.current = layer;
    }
    if (layer.parentElement !== host) host.appendChild(layer);
    return layer;
  }, [editor]);
  useEffect(
    () => () => {
      layerRef.current?.remove();
      layerRef.current = null;
    },
    []
  );

  // Out of the editor's own box, the bubble no longer scrolls with it — and
  // the page may scroll an inner container rather than the window, which is
  // all the plugin listens to. Follow any scroll while it is showing.
  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (frame || editor.isDestroyed || editor.state.selection.empty) return;
      if (!editor.view.hasFocus() && !layerRef.current?.contains(document.activeElement)) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(PLUGIN_KEY, "updatePosition"));
      });
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      cancelAnimationFrame(frame);
    };
  }, [editor]);

  // Above the page's cards and sticky chrome; the positioned element is the
  // plugin's own, so the layer is set on it rather than on a class.
  const menuRef = useCallback((el: HTMLDivElement | null) => {
    if (el) el.style.zIndex = "60";
  }, []);

  // What "under the selection" means. A selection that wraps has a bounding
  // box as wide as the paragraph, whose middle is nowhere near the words, so
  // anchor to the part on its last line — where the cursor ends and the
  // bubble sits below.
  const getReferencedVirtualElement = useCallback(() => {
    const rect = () => {
      const { view, state } = editor;
      const { from, to } = state.selection;
      try {
        const start = view.domAtPos(from);
        const end = view.domAtPos(to);
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
        return rects[rects.length - 1] ?? range.getBoundingClientRect();
      } catch {
        const a = view.coordsAtPos(to);
        return new DOMRect(a.left, a.top, 0, a.bottom - a.top);
      }
    };
    return { getBoundingClientRect: rect, getClientRects: () => [rect()] };
  }, [editor]);

  const shouldShow = useCallback(
    ({ editor, view, state, element }: { editor: Editor; view: Editor["view"]; state: Editor["state"]; element: HTMLElement }) => {
      if (!editor.isEditable) return false;
      const { from, to, empty } = state.selection;
      if (empty) return false;
      const hasFocus = view.hasFocus() || element.contains(document.activeElement);
      if (!hasFocus) return false;
      return state.doc.textBetween(from, to).trim().length > 0;
    },
    []
  );

  const openList = () => {
    const { from, to } = editor.state.selection;
    rangeRef.current = { from, to };
    const first = editor.state.doc.textBetween(from, to).trimStart()[0] ?? "";
    setCapitalize(first !== first.toLowerCase());
    setQuery("");
    // Start on the most recent person, the likeliest pick; else the list.
    setActive([1, 0]);
    setOpen(true);
  };

  const close = () => {
    setOpen(false);
    rangeRef.current = null;
    editor.commands.focus();
  };

  const pick = (line: Line, text: string) => {
    if (line.speakerId) onUsed(line.speakerId);
    const range = rangeRef.current ?? editor.state.selection;
    const { from, to } = range;
    setOpen(false);
    rangeRef.current = null;
    // insertText keeps the marks at the start of the range (a bold phrase
    // stays bold) and treats the label as text, never as HTML.
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.insertText(text, from, to);
        return true;
      })
      .run();
  };

  // Clamped at render, so a filter that shortens the list never leaves the
  // cursor pointing past its end.
  const activeLine = Math.min(active[0], lines.length - 1);
  const activeTile = Math.min(active[1], lines[activeLine].tiles.length - 1);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive([Math.min(activeLine + 1, lines.length - 1), 0]);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive([Math.max(activeLine - 1, 0), 0]);
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      // Only with the caret at the end of the filter box, so ←→ still edit
      // what was typed.
      const input = e.currentTarget;
      if (input.selectionStart !== input.value.length) return;
      e.preventDefault();
      const max = lines[activeLine].tiles.length - 1;
      setActive([activeLine, e.key === "ArrowRight" ? Math.min(activeTile + 1, max) : Math.max(activeTile - 1, 0)]);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const line = lines[activeLine];
      const text = line?.tiles[activeTile];
      if (line && text) pick(line, text);
    }
  };

  const renderLine = (index: number, className?: string, fill = false) => {
    const line = lines[index];
    return (
      <div key={line.key} role="option" aria-selected={index === activeLine} className={cn("flex gap-1.5", className)}>
        {line.tiles.map((text, j) => {
          const on = index === activeLine && j === activeTile;
          const main = j === 0 && line.speakerId !== null;
          return (
            <button
              key={text}
              type="button"
              title={text}
              onMouseDown={(e) => e.preventDefault()}
              // Move, not enter: the popover can open under a resting
              // pointer, and that must not steal the keyboard's start.
              onMouseMove={() => {
                if (index !== activeLine || j !== activeTile) setActive([index, j]);
              }}
              onClick={() => pick(line, text)}
              className={cn(TILE, fill && "flex-1 justify-center", on ? TILE_ACTIVE : main ? TILE_MAIN : TILE_OTHER, main && "min-w-0")}
            >
              {/* A long main label ends in "…" rather than wrapping the line. */}
              <span className="truncate">{text}</span>
            </button>
          );
        })}
      </div>
    );
  };

  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  return (
    <BubbleMenu
      editor={editor}
      ref={menuRef}
      pluginKey={PLUGIN_KEY}
      options={FLOATING_OPTIONS}
      appendTo={appendTo}
      getReferencedVirtualElement={getReferencedVirtualElement}
      shouldShow={shouldShow}
    >
      {!open ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={openList}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 font-medium shadow-lg transition-colors hover:brightness-110"
          style={{ background: "var(--primary-900)", color: "white", fontSize: "0.8125rem" }}
        >
          <UserRoundPen className="h-4 w-4" aria-hidden="true" />
          Replace with name
        </button>
      ) : (
        <div
          className="grid max-h-[60vh] w-[37.5rem] max-w-[calc(100vw-2rem)] grid-cols-1 overflow-y-auto rounded-lg shadow-lg sm:max-h-none sm:grid-cols-2 sm:overflow-hidden"
          style={{ background: "var(--card)", border: "1px solid var(--border)" }}
          role="dialog"
          aria-label="Replace with name"
        >
          {/* Left: pronouns in line with the filter box, then recent. */}
          <div
            className="min-w-0 border-b pb-2 sm:border-b-0 sm:border-r"
            style={{ background: "var(--surface)", borderColor: "var(--border-light)" }}
            role="listbox"
            aria-label="Pronouns and recent speakers"
          >
            <div className="flex h-12 items-center px-2">{renderLine(0, "w-full", true)}</div>
            {recentSpeakers.length > 0 && (
              <>
                <div className={HEADING} style={{ fontSize: "0.6875rem", color: "var(--text-light)" }}>
                  Recent
                </div>
                <div className="space-y-1.5 px-3">{recentSpeakers.map((_, i) => renderLine(1 + i))}</div>
              </>
            )}
          </div>

          {/* Right: the filter box, then everyone. */}
          <div className="min-w-0">
            <div className="flex h-12 items-center px-2">
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  // Typing means looking for someone: jump to the first match.
                  setActive([directoryStart, 0]);
                }}
                onKeyDown={onKeyDown}
                placeholder="Find a speaker…"
                aria-label="Find a speaker"
                className="h-8 w-full rounded-md px-2.5 outline-none"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem" }}
              />
            </div>
            <div className="max-h-72 overflow-y-auto pb-2" role="listbox" aria-label="All speakers">
              {directory.map((s, i) => {
                const header = i === 0 || directory[i - 1].group !== s.group ? GROUP_LABELS[s.group] : null;
                return (
                  <div key={s.id}>
                    {header && (
                      <div className={HEADING} style={{ fontSize: "0.6875rem", color: "var(--text-light)" }}>
                        {header}
                      </div>
                    )}
                    {renderLine(directoryStart + i, "px-3 py-0.5")}
                  </div>
                );
              })}
              {directory.length === 0 && (
                <div className="px-3 py-2" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                  {!loaded ? (
                    "Loading speakers…"
                  ) : speakers.length === 0 ? (
                    <>
                      No speakers yet. Add them in{" "}
                      <a href={`${prefix}/admin/settings/meeting#meeting-speakers`} className="underline">
                        Settings → Meeting
                      </a>
                      .
                    </>
                  ) : (
                    "No speaker matches."
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </BubbleMenu>
  );
}
