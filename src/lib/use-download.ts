"use client";

// Downloads are now managed app-level by DownloadProvider so they survive page
// navigation and surface in the top-right download shelf. This re-export keeps the
// existing `@/lib/use-download` import path working.
export { useDownload } from "@/lib/download-context";
