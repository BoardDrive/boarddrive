"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";

export default function StopImpersonatingButton({ returnPath = "/platform/users" }: { returnPath?: string }) {
  const [loading, setLoading] = useState(false);

  async function stop() {
    setLoading(true);
    try {
      await fetch("/api/platform/impersonate", { method: "DELETE" });
      window.location.href = returnPath;
    } catch {
      setLoading(false);
    }
  }

  return (
    <button
      onClick={stop}
      disabled={loading}
      style={{
        background: "white",
        color: "#dc2626",
        border: "none",
        padding: "4px 12px",
        borderRadius: "6px",
        fontWeight: 600,
        fontSize: "0.875rem",
        cursor: loading ? "wait" : "pointer",
        opacity: loading ? 0.7 : 1,
      }}
    >
      {loading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
      {loading ? "Stopping…" : "Stop impersonating"}
    </button>
  );
}
