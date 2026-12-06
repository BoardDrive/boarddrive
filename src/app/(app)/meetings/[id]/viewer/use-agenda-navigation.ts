"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Section } from "@/lib/types";

/**
 * Everything that keeps "which item am I looking at" in sync across the four
 * ways a reader can move around the agenda: the table of contents, the arrow
 * keys, the URL hash, and plain scrolling.
 *
 * The pieces are coupled by a single scroll lock, which is why they live in one
 * hook rather than four. A programmatic smooth-scroll fires the same
 * intersection events as a manual one, so without the lock the scroll-spy would
 * fight the click that started the scroll and land the highlight on whatever
 * item happened to pass the viewport mid-animation.
 */
export function useAgendaNavigation({
  sections,
  allSections,
  keyNavDisabled,
}: {
  /** Role-filtered sections — what the reader can actually navigate. */
  sections: Section[];
  /** Every section on the meeting, for resolving a hash into its section. */
  allSections: Section[];
  keyNavDisabled: boolean;
}) {
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [sectionHeaderInView, setSectionHeaderInView] = useState(true);

  const contentRef = useRef<HTMLDivElement>(null);
  const sectionHeaderRef = useRef<HTMLDivElement>(null);
  const scrollLockRef = useRef(false);
  const scrollLockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingScrollRef = useRef<string | null>(null);
  /** Latches once the URL hash has been resolved, so the jump happens once. */
  const hashHandledRef = useRef(false);
  const hashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Where the reader was in each section when they left it, so the pager's
   * Previous is an undo of the advance rather than a second trip through a
   * section they have already read. Only a backwards move consults it — a
   * sidebar jump still lands at the top, because that is a decision to go
   * somewhere, not a decision to go back.
   */
  const sectionScrollRef = useRef<Map<string, number>>(new Map());
  const restoreScrollRef = useRef<number | null>(null);

  const activeSectionId = selectedSectionId ?? sections[0]?.id ?? null;
  const activeSection = sections.find((s) => s.id === activeSectionId) ?? sections[0] ?? null;

  const scrollToItem = useCallback((itemId: string) => {
    // Set the highlight immediately so the TOC reflects the click, not whatever
    // the observer happens to see mid-scroll.
    setSelectedItemId(itemId);
    scrollLockRef.current = true;
    if (scrollLockTimerRef.current) clearTimeout(scrollLockTimerRef.current);
    scrollLockTimerRef.current = setTimeout(() => {
      scrollLockRef.current = false;
    }, 800);
    document.getElementById(`item-${itemId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  /**
   * The one way to change section from outside this hook. It records where the
   * reader was in the section they are leaving, and — going backwards only —
   * arms the restore the section-change effect below applies.
   */
  const goToSection = useCallback(
    (sectionId: string, direction?: "prev" | "next") => {
      // Re-selecting the section already on screen is a no-op state write, so
      // the effect below never runs — and an armed restore would sit there
      // waiting to be spent on the next real move.
      if (sectionId === activeSectionId) return;
      const container = contentRef.current;
      if (container && activeSectionId) {
        sectionScrollRef.current.set(activeSectionId, container.scrollTop);
      }
      restoreScrollRef.current =
        direction === "prev" ? (sectionScrollRef.current.get(sectionId) ?? null) : null;
      setSelectedSectionId(sectionId);
    },
    [activeSectionId],
  );

  // Arrow keys: up/down scrolls, left/right switches sections. Disabled entirely
  // while Minutes Mode is open — the secretary needs arrow keys for caret
  // movement inside the contenteditable notes editor (TipTap renders a div, not
  // a textarea, so the input/textarea check below doesn't catch it).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (keyNavDisabled) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.target instanceof HTMLElement && e.target.isContentEditable) return;
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const container = contentRef.current;
        // At the edge of a section the arrow keys do what the pager sitting
        // there does, rather than pushing against a scroll that has run out.
        if (container) {
          const currentIdx = sections.findIndex((s) => s.id === activeSectionId);
          const atBottom =
            container.scrollTop + container.clientHeight >= container.scrollHeight - 2;
          const atTop = container.scrollTop <= 1;
          if (e.key === "ArrowDown" && atBottom && currentIdx > -1 && currentIdx < sections.length - 1) {
            goToSection(sections[currentIdx + 1].id, "next");
            return;
          }
          if (e.key === "ArrowUp" && atTop && currentIdx > 0) {
            goToSection(sections[currentIdx - 1].id, "prev");
            return;
          }
        }
        container?.scrollBy({ top: e.key === "ArrowDown" ? 200 : -200, behavior: "smooth" });
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const currentIdx = sections.findIndex((s) => s.id === activeSectionId);
        if (currentIdx === -1) return;
        const nextIdx =
          e.key === "ArrowRight"
            ? Math.min(currentIdx + 1, sections.length - 1)
            : Math.max(currentIdx - 1, 0);
        if (nextIdx === currentIdx) return;
        e.preventDefault();
        goToSection(sections[nextIdx].id, e.key === "ArrowRight" ? "next" : "prev");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sections, activeSectionId, keyNavDisabled, goToSection]);

  // Section changed: either finish a cross-section item jump, or reset to the top.
  useEffect(() => {
    if (pendingScrollRef.current) {
      const id = pendingScrollRef.current;
      pendingScrollRef.current = null;
      restoreScrollRef.current = null;
      requestAnimationFrame(() => {
        const el = document.getElementById(`item-${id}`);
        if (el) {
          setSelectedItemId(id);
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
      return;
    }
    // Normally the top; after a backwards move through the pager, wherever the
    // reader left this section. The scroll-spy effect below re-observes for the
    // new section right after this one runs, so a restored position corrects
    // its own TOC highlight — which is why the first item is only selected
    // outright when there is nothing to restore.
    const restore = restoreScrollRef.current;
    restoreScrollRef.current = null;
    if (contentRef.current) contentRef.current.scrollTop = restore ?? 0;
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "auto" });
    // `!restore` rather than a null check: a section left at the very top
    // restores to 0, and 0 is the top — the header is in view and the first
    // item is the right one to highlight, same as a fresh arrival.
    setSectionHeaderInView(!restore);
    const firstItemId = activeSection?.items[0]?.id;
    if (!restore && firstItemId) setSelectedItemId(firstItemId);
    // Deliberately keyed on the section alone — re-running when `activeSection`
    // identity changes would reset the scroll position on every hydration merge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSectionId]);

  // Track whether the in-page section header is visible. When it scrolls behind
  // the sticky mobile header, the header swaps the date for the section title.
  useEffect(() => {
    const el = sectionHeaderRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => setSectionHeaderInView(entry.isIntersecting),
      { root: null, rootMargin: "-48px 0px 0px 0px", threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeSectionId]);

  // Scroll to the item referenced by the URL hash (#item-abc123), from a
  // bookmark or from a deep link like the Tools menu's "Capture during meeting".
  //
  // Deliberately NOT mount-only: the page server-renders the first section and
  // hydrates the rest after first paint (useSectionHydration), so on mount a
  // hash pointing into any later section resolves to nothing. Re-running as
  // `allSections` fills in is what lets those links land; the ref makes sure the
  // jump happens exactly once, no matter how many times that takes.
  useEffect(() => {
    if (hashHandledRef.current) return;
    const hash = window.location.hash;
    if (!hash.startsWith("#item-")) return;
    const itemId = hash.slice("#item-".length);
    const targetSection = allSections.find((s) => s.items.some((i) => i.id === itemId));
    // Not an error — the section holding it probably hasn't hydrated yet. Leave
    // the flag clear so the next render gets another attempt.
    if (!targetSection) return;
    hashHandledRef.current = true;
    if (targetSection.id !== activeSectionId) {
      pendingScrollRef.current = itemId;
      setSelectedSectionId(targetSection.id);
      return;
    }
    // Already on the right section — wait for render, then scroll.
    //
    // The timer lives in a ref and is cleared on unmount only, NOT in this
    // effect's cleanup. Because the effect re-runs (hydration changes
    // `allSections`, StrictMode double-invokes in dev) while `hashHandledRef`
    // latches the retry shut, a cleanup here would cancel the pending scroll and
    // nothing would ever reschedule it.
    hashTimerRef.current = setTimeout(() => scrollToItem(itemId), 300);
  }, [allSections, activeSectionId, scrollToItem]);

  useEffect(
    () => () => {
      if (hashTimerRef.current) clearTimeout(hashTimerRef.current);
    },
    []
  );

  // Scroll-spy: keep the TOC highlight in sync with which item is in view.
  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;
    const observer = new IntersectionObserver(
      (entries) => {
        // Skip observer-driven updates while a programmatic scroll is in flight.
        if (scrollLockRef.current) return;
        const visible = entries.filter((e) => e.isIntersecting);
        if (visible.length === 0) return;
        const topmost = visible.reduce((a, b) =>
          a.boundingClientRect.top < b.boundingClientRect.top ? a : b,
        );
        const itemId = topmost.target.getAttribute("data-item-id");
        if (itemId) setSelectedItemId(itemId);
      },
      { root: container, rootMargin: "-15% 0px -60% 0px", threshold: 0 },
    );
    container.querySelectorAll("[data-item-id]").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [activeSectionId]);

  return {
    contentRef,
    sectionHeaderRef,
    sectionHeaderInView,
    selectedItemId,
    activeSectionId,
    activeSection,
    goToSection,
    scrollToItem,
  };
}
