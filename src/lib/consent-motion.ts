import { htmlToPlainText } from "@/lib/board-context";

// "- ", "• ", "* ", "1. ", "1) " — but not an agenda prefix like "7.A", which
// has no space after the dot.
const BULLET = /^(?:[-*•‣–]\s+|\d+[.)]\s+)/;

/**
 * Turn the model's consent motion into the section's rich-text motion: the
 * lead-in ("I move to approve…") as a paragraph, each item as a bullet.
 *
 * The output is always rebuilt from plain text and escaped. The prompt asks
 * for dash lines, but it is district-editable, so the model may return HTML
 * instead; its tags are stripped (block ends become line breaks) rather than
 * trusted or shown as text.
 */
export function consentMotionToHtml(modelOutput: string): string {
  const lines = htmlToPlainText(modelOutput)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return "";

  const [lead, ...rest] = lines;
  const items = rest
    .map((line) => line.replace(BULLET, "").trim())
    .filter((line) => line.length > 0);

  const leadHtml = `<p>${escapeHtml(lead.replace(BULLET, ""))}</p>`;
  if (items.length === 0) return leadHtml;
  return `${leadHtml}<ul>${items.map((item) => `<li><p>${escapeHtml(item)}</p></li>`).join("")}</ul>`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
