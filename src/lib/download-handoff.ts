/** Top-right download shelf the packet modal shrinks toward. */
export const DOWNLOAD_HANDOFF_TARGET = "[data-download-handoff-target]";

/** Pixel transform-origin so a shrinking element collapses toward the handoff target. */
export function handoffTransformOrigin(el: HTMLElement): string | null {
  const target = document.querySelector(DOWNLOAD_HANDOFF_TARGET);
  if (!target) return null;
  const from = el.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const x = to.left + to.width / 2 - from.left;
  const y = to.top + to.height / 2 - from.top;
  return `${x}px ${y}px`;
}
