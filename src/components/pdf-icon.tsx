/**
 * A red PDF mark — a "PDF" tile like WordIcon's "W" — drawn to sit beside
 * WordIcon and GoogleDriveIcon in the minutes chrome at the same size and
 * visual weight. The letters are paths, not <text>, so they render the same
 * in every browser at 20px.
 */
export default function PdfIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1" y="3" width="22" height="18" rx="3" fill="#D93025" />
      <g fill="none" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {/* P */}
        <path d="M4.2 16V8h2.4a2.1 2.1 0 0 1 0 4.2H4.2" />
        {/* D */}
        <path d="M10.1 16V8h1.6a3.3 4 0 0 1 0 8z" />
        {/* F */}
        <path d="M16.6 16V8h3.4M16.6 11.8h2.8" />
      </g>
    </svg>
  );
}
