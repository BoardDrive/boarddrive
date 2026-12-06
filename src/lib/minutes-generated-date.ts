/**
 * "11/07/2026 at 09:05 AM" — when an AI Minute Maker run was generated.
 *
 * Every part is zero-padded, so the line holds the same width from one run to
 * the next and the header buttons beside it don't shift. Shared by the
 * shelf's header and the PDFs it downloads. Client-safe.
 */
export function formatGeneratedDate(iso: string | Date): string {
  const date = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = date.getHours();
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  return (
    `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()} ` +
    `at ${pad(h12)}:${pad(date.getMinutes())} ${hours < 12 ? "AM" : "PM"}`
  );
}
