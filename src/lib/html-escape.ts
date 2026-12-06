/**
 * Escape text for HTML element content or a quoted attribute value: the five
 * characters that can end either (`& < > " '`). Used by the email builders,
 * which interpolate user- and district-supplied text into HTML bodies.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
