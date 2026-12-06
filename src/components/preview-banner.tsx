"use client";

import { PREVIEW_BANNER_HEIGHT, isPreviewEnv } from "@/lib/banners";

/**
 * In flow, like the impersonation banner — the height is declared rather than
 * intrinsic so AppShell can publish `--banner-offset` server-side and the fixed
 * chrome clears it without measuring. See src/lib/banners.ts.
 */
export default function PreviewBanner() {
  if (!isPreviewEnv()) return null;

  return (
    <div
      style={{
        height: PREVIEW_BANNER_HEIGHT,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#f59e0b",
        color: "#000",
        fontSize: "12px",
        fontWeight: 700,
        letterSpacing: "0.1em",
        textTransform: "uppercase",
      }}
    >
      Preview
    </div>
  );
}
