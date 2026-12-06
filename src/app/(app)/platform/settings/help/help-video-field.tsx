"use client";

import { useRef, useState } from "react";
import { uploadHelpVideo } from "@/lib/storage/client-upload";

interface VideoInfo {
  fileName: string | null;
  contentType: string | null;
  sizeBytes: number | null;
}

function formatSize(bytes: number | null): string {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

export function HelpVideoField({
  topicId,
  video,
  onChange,
}: {
  topicId: string;
  video: VideoInfo | null;
  onChange: () => void;
}) {
  const [current, setCurrent] = useState(video);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    setUploading(true);
    setError(null);
    setProgress(0);
    try {
      const { pathname } = await uploadHelpVideo({
        file,
        topicId,
        handleUploadUrl: `/api/platform/help-articles/${topicId}/upload-token`,
        onProgress: setProgress,
      });
      const res = await fetch(`/api/platform/help-articles/${topicId}/video`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageKey: pathname,
          fileName: file.name,
          contentType: file.type || "video/mp4",
          sizeBytes: file.size,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || "Could not save the video");
      }
      setCurrent({ fileName: file.name, contentType: file.type, sizeBytes: file.size });
      onChange();
    } catch (err) {
      console.error("[help-video-field] upload failed:", err);
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function handleRemove() {
    setError(null);
    const res = await fetch(`/api/platform/help-articles/${topicId}/video`, { method: "DELETE" });
    if (!res.ok) {
      setError("Could not remove the video");
      return;
    }
    setCurrent(null);
    onChange();
  }

  return (
    <div>
      <label className="block font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
        Video
      </label>
      <div
        className="rounded-lg p-3"
        style={{ border: "1px solid var(--border-light)", background: "var(--primary-50)" }}
      >
        {current ? (
          <div className="flex items-center gap-3">
            <div className="flex-1 min-w-0">
              <video
                controls
                preload="metadata"
                src={`/api/help/topics/${topicId}/video`}
                className="w-full rounded-md mb-2"
                style={{ maxHeight: "220px", background: "#000" }}
              />
              <div className="truncate" style={{ fontSize: "0.8125rem", fontWeight: 600, color: "var(--text)" }}>
                {current.fileName}
              </div>
              {current.sizeBytes != null && (
                <div style={{ fontSize: "0.75rem", color: "var(--text-light)" }}>{formatSize(current.sizeBytes)}</div>
              )}
            </div>
            <div className="flex flex-col gap-2 shrink-0">
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="px-3 py-1.5 rounded-lg text-sm font-medium"
                style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text)" }}
                disabled={uploading}
              >
                Replace
              </button>
              <button
                type="button"
                onClick={handleRemove}
                className="px-3 py-1.5 rounded-lg text-sm font-medium"
                style={{ border: "none", background: "none", color: "var(--danger)" }}
                disabled={uploading}
              >
                Remove
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <p style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
              No video attached for this topic.
            </p>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="px-3 py-1.5 rounded-lg text-sm font-medium shrink-0"
              style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text)" }}
              disabled={uploading}
            >
              Attach video
            </button>
          </div>
        )}
        {uploading && (
          <p className="mt-2" style={{ fontSize: "0.75rem", color: "var(--text-light)" }}>
            Uploading… {progress}%
          </p>
        )}
        {error && (
          <p className="mt-2" style={{ fontSize: "0.75rem", color: "var(--danger)" }}>
            {error}
          </p>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleFile(file);
        }}
      />
    </div>
  );
}
