"use client";

import { useEffect, useRef } from "react";

interface DiffPart {
  text: string;
  changed?: boolean;
}

/** Word-level LCS diff — same idea as `git diff --word-diff`, scoped down to
 * "what's new on the suggested side," which is all callers need. Splits on
 * whitespace boundaries (keeping the whitespace as its own token) so spacing
 * survives untouched, then walks the LCS table to mark which suggested-side
 * tokens have no match in current. Adjacent tokens sharing a status are
 * merged into one span so a multi-word phrase highlights as one continuous
 * block instead of word-by-word confetti. Plain-text only — do not feed it
 * HTML, since it has no notion of tags and will happily split one open in
 * half. */
export function diffWords(current: string, suggested: string): DiffPart[] {
  const a = current.split(/(\s+)/);
  const b = suggested.split(/(\s+)/);
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const tokens: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      tokens.push({ text: b[j], changed: false });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      tokens.push({ text: b[j], changed: true });
      j++;
    }
  }
  while (j < n) {
    tokens.push({ text: b[j], changed: true });
    j++;
  }

  const merged: DiffPart[] = [];
  for (const t of tokens) {
    const last = merged[merged.length - 1];
    if (last && last.changed === t.changed) last.text += t.text;
    else merged.push({ ...t });
  }
  return merged;
}

function getCaretCharOffset(root: HTMLElement, sel: Selection): number {
  const range = sel.getRangeAt(0).cloneRange();
  range.selectNodeContents(root);
  range.setEnd(sel.anchorNode ?? root, sel.anchorOffset);
  return range.toString().length;
}

function setCaretCharOffset(root: HTMLElement, offset: number) {
  const sel = window.getSelection();
  if (!sel) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  let node = walker.nextNode();
  while (node) {
    const len = node.textContent?.length ?? 0;
    if (remaining <= len) {
      const range = document.createRange();
      range.setStart(node, remaining);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    remaining -= len;
    node = walker.nextNode();
  }
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * An editable, plain-text field that opens showing which words are new or
 * different from `current` — highlighted inline, word-level — instead of a
 * plain copy of `original`. It's a contentEditable, not a `<textarea>`: a
 * textarea can only hold plain text, and the whole point here is inline
 * color on specific words.
 *
 * The diff spans are painted once, imperatively, on mount; after that the
 * DOM inside is never touched by React (there are no children in the JSX
 * below) so typing never fights a re-render. The first keystroke that
 * actually changes the text strips the span markup down to one plain text
 * node — same DOM, no highlight — via `el.textContent = el.textContent`,
 * preserving the caret position across the strip, so every keystroke after
 * that is ordinary plain-text editing.
 */
export function InlineDiffEditable({
  current,
  original,
  onChange,
  className,
  style,
}: {
  /** The field's existing (pre-suggestion) plain text — the diff baseline. */
  current: string;
  /** The AI's original suggestion, before any user edits — painted once on
   *  mount, then left alone; this isn't a controlled `value` prop, since the
   *  DOM inside is owned imperatively from that point on (see below). */
  original: string;
  onChange: (next: string) => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const strippedRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    strippedRef.current = false;
    el.innerHTML = "";
    for (const part of diffWords(current, original)) {
      if (part.changed) {
        const span = document.createElement("span");
        span.textContent = part.text;
        span.style.background = "var(--success-bg)";
        span.style.color = "var(--success)";
        span.style.borderRadius = "3px";
        span.style.padding = "0 1px";
        el.appendChild(span);
      } else {
        el.appendChild(document.createTextNode(part.text));
      }
    }
    // Paint once for this (current, original) pair — re-running on every
    // keystroke would fight the user's own edits and the caret with them.
  }, [current, original]);

  const handleInput = () => {
    const el = ref.current;
    if (!el) return;
    if (!strippedRef.current) {
      strippedRef.current = true;
      const sel = window.getSelection();
      const caretOffset = sel && sel.rangeCount > 0 ? getCaretCharOffset(el, sel) : null;
      el.textContent = el.textContent;
      if (caretOffset !== null) {
        setCaretCharOffset(el, caretOffset);
      } else {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    }
    onChange(el.textContent ?? "");
  };

  return (
    <div
      ref={ref}
      contentEditable
      suppressContentEditableWarning
      onInput={handleInput}
      className={className}
      style={style}
    />
  );
}
