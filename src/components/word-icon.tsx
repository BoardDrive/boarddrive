/**
 * A blue Word-document mark — a "W" tile over a three-band page — inlined as
 * SVG so it renders at any size with no network request. The counterpart to
 * GoogleDriveIcon on the minutes editors, where it marks the .docx download.
 *
 * Drawn nearly edge to edge in its 24×24 box so it carries the same visual
 * weight as the Drive mark beside it at the same className size.
 */
export default function WordIcon({
  className = "w-4 h-4",
}: {
  className?: string;
}) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M10.7 1h10.6a2.2 2.2 0 0 1 2.2 2.2v5.13H8.5V3.2A2.2 2.2 0 0 1 10.7 1z" fill="#41A5EE" />
      <rect x="8.5" y="8.33" width="15" height="7.34" fill="#2B7CD3" />
      <path d="M8.5 15.67h15v5.13a2.2 2.2 0 0 1-2.2 2.2H10.7a2.2 2.2 0 0 1-2.2-2.2z" fill="#185ABD" />
      <rect x="0.5" y="4.5" width="15" height="15" rx="2" fill="#103F91" />
      <path
        d="M3.25 8 5.375 16 8 10 10.625 16 12.75 8"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
