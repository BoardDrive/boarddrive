export function getFileIcon(mimeType: string) {
  // Link attachments are stored with mimeType "text/html" (see link-attachment-input.tsx)
  if (mimeType === "text/html") return { icon: "LINK", color: "#0ea5e9" };
  // HTML paste attachments — sanitized inline HTML rendered in a sandbox.
  if (mimeType === "text/html-snippet") return { icon: "HTML", color: "#0d9488" };
  if (mimeType.includes("pdf")) return { icon: "PDF", color: "#dc2626" };
  if (mimeType.includes("sheet") || mimeType.includes("excel") || mimeType === "text/csv")
    return { icon: "XLS", color: "#16a34a" };
  if (mimeType.includes("presentation") || mimeType.includes("powerpoint"))
    return { icon: "PPT", color: "#ea580c" };
  if (mimeType.includes("wordprocessingml") || mimeType.includes("msword") || mimeType.includes("word"))
    return { icon: "DOC", color: "#2563eb" };
  const imageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"];
  if (imageTypes.some((t) => mimeType.includes(t))) return { icon: "IMG", color: "#7c3aed" };
  return { icon: "FILE", color: "#6b7280" };
}

export function FileTypeBadge({
  mimeType,
  isPrivate,
  onPreview,
}: {
  mimeType: string;
  isPrivate?: boolean;
  onPreview?: () => void;
}) {
  const { icon, color } = getFileIcon(mimeType);
  const bg = isPrivate === undefined ? color : isPrivate ? "var(--private)" : "#6b7280";

  if (onPreview) {
    return (
      <button
        onClick={onPreview}
        title="Preview file"
        className="inline-flex flex-col items-center justify-center w-16 h-16 rounded-lg font-bold text-white shrink-0 gap-0.5 transition-opacity hover:opacity-80"
        style={{ background: bg, fontSize: "0.6rem" }}
      >
        <span style={{ fontSize: "0.65rem", fontWeight: 700, letterSpacing: "0.02em" }}>{icon}</span>
        <svg className="w-3.5 h-3.5 opacity-90" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
          <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
        </svg>
        <span style={{ fontSize: "0.5rem", fontWeight: 600, letterSpacing: "0.04em", opacity: 0.9 }}>PREVIEW</span>
      </button>
    );
  }

  return (
    <span
      className="inline-flex items-center justify-center w-10 h-10 rounded-lg font-bold text-white shrink-0"
      style={{ background: bg, fontSize: "0.75rem" }}
    >
      {icon}
    </span>
  );
}
