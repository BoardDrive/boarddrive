"use client";

import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";

export interface DownloadFile {
  name: string;
  /** Bytes — used only to pace the on-screen filename reveal, never the fetch. */
  size: number;
}

export type DownloadStatus = "working" | "done" | "error";

/** Tile visibility during modal → shelf handoff animation. */
export type TileEntrance = "shown" | "deferred" | "entering";

export interface DownloadTask {
  id: string;
  label: string;
  files: DownloadFile[];
  status: DownloadStatus;
  startedAt: number;
  /** Estimated generation duration (ms) used to pace the filename reveal. */
  estMs: number;
  tileEntrance: TileEntrance;
  /** Set when the PDF blob has arrived — tile fast-forwards the file list, then done. */
  readyAt?: number;
}

export interface StartDownloadOptions {
  label?: string;
  /** Files being merged, so the tile can scroll through them as it works. */
  files?: DownloadFile[];
  /** Wait for the packet modal shrink before showing the download shelf. */
  deferTileEntrance?: boolean;
}

interface DownloadContextValue {
  tasks: DownloadTask[];
  download: (url: string, opts?: StartDownloadOptions) => void;
  dismiss: (id: string) => void;
  /** Abort an in-progress fetch and remove the tile. */
  cancel: (id: string) => void;
  /** Reveal a deferred tile after the packet modal has shrunk toward the shelf. */
  beginTileEntrance: (taskId?: string) => void;
  completeTileEntrance: (taskId: string) => void;
}

const DownloadContext = createContext<DownloadContextValue>({
  tasks: [],
  download: () => {},
  dismiss: () => {},
  cancel: () => {},
  beginTileEntrance: () => {},
  completeTileEntrance: () => {},
});

/** Show every filename by this fraction of estMs (fetch often finishes sooner). */
const REVEAL_PACE_RATIO = 0.4725;
export { REVEAL_PACE_RATIO };

// Pace model (mirrors the retired estimate bar): base + per-file + per-MB. Used
// ONLY to pace the on-screen reveal of filenames, never to gate the real fetch —
// the tile holds on the last file until the actual download lands.
const BASE_MS = 1500;
const MS_PER_FILE = 100;
const MS_PER_MB = 600;
const MIN_MS = 1200;
const DONE_DISMISS_MS = 10_000;
const ERROR_DISMISS_MS = 15_000;

function estimateMs(files: DownloadFile[]): number {
  const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
  const mb = totalBytes / (1024 * 1024);
  return Math.max(MIN_MS, BASE_MS + files.length * MS_PER_FILE + mb * MS_PER_MB);
}

/**
 * App-level download manager. Mounted in the root layout so a download keeps
 * running (and stays visible in the top-right shelf) while the user navigates.
 */
export function DownloadProvider({ children }: { children: ReactNode }) {
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const abortRef = useRef<Map<string, AbortController>>(new Map());

  const remove = useCallback((id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    abortRef.current.delete(id);
  }, []);

  const cancel = useCallback(
    (id: string) => {
      abortRef.current.get(id)?.abort();
      remove(id);
    },
    [remove],
  );

  const finish = useCallback(
    (id: string, status: Exclude<DownloadStatus, "working">) => {
      setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, status } : t)));
      const timer = setTimeout(
        () => remove(id),
        status === "done" ? DONE_DISMISS_MS : ERROR_DISMISS_MS,
      );
      timersRef.current.set(id, timer);
    },
    [remove],
  );

  const beginTileEntrance = useCallback((taskId?: string) => {
    setTasks((prev) => {
      const targetId =
        taskId ??
        [...prev].reverse().find((t) => t.tileEntrance === "deferred")?.id;
      if (!targetId) return prev;
      return prev.map((t) =>
        t.id === targetId ? { ...t, tileEntrance: "entering" as const } : t,
      );
    });
  }, []);

  const completeTileEntrance = useCallback((taskId: string) => {
    setTasks((prev) =>
      prev.map((t) =>
        t.id === taskId ? { ...t, tileEntrance: "shown" as const } : t,
      ),
    );
  }, []);

  const download = useCallback(
    (url: string, opts?: StartDownloadOptions) => {
      const id = crypto.randomUUID();
      const files = opts?.files ?? [];
      setTasks((prev) => [
        ...prev,
        {
          id,
          label: opts?.label ?? "Download",
          files,
          status: "working",
          startedAt: Date.now(),
          estMs: estimateMs(files),
          tileEntrance: opts?.deferTileEntrance ? ("deferred" as const) : ("entering" as const),
        },
      ]);

      const controller = new AbortController();
      abortRef.current.set(id, controller);

      // Fetch here in the provider (lives in the root layout) so it survives
      // page navigation. We download the blob ourselves rather than handing the
      // URL to the browser so we know exactly when it lands and can flip the
      // tile to a checkmark.
      void (async () => {
        try {
          const res = await fetch(url, { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (!res.ok) {
            finish(id, "error");
            return;
          }
          const blob = await res.blob();
          if (controller.signal.aborted) return;
          const disposition = res.headers.get("Content-Disposition") ?? "";
          const match = disposition.match(/filename="([^"]+)"/);
          const objectUrl = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = objectUrl;
          a.download = match?.[1] ?? "download.pdf";
          // Mark ready so the tile can sprint through remaining filenames before "done".
          setTasks((prev) =>
            prev.map((t) => (t.id === id ? { ...t, readyAt: Date.now() } : t)),
          );
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(objectUrl);
          const catchUpMs =
            files.length > 0
              ? Math.min(945, Math.max(368, files.length * 47))
              : 263;
          await new Promise((r) => setTimeout(r, catchUpMs));
          if (controller.signal.aborted) return;
          finish(id, "done");
        } catch (err) {
          if (controller.signal.aborted) return;
          console.error("[download] failed:", err);
          finish(id, "error");
        } finally {
          abortRef.current.delete(id);
        }
      })();
    },
    [finish],
  );

  return (
    <DownloadContext.Provider
      value={{ tasks, download, dismiss: remove, cancel, beginTileEntrance, completeTileEntrance }}
    >
      {children}
    </DownloadContext.Provider>
  );
}

/** Trigger downloads. Drop-in for the old useDownload — returns { download }. */
export function useDownload() {
  const { download } = useContext(DownloadContext);
  return { download };
}

/** Read the active download tasks (for the top-right shelf). */
export function useDownloadTasks() {
  const { tasks, dismiss, cancel, beginTileEntrance, completeTileEntrance } =
    useContext(DownloadContext);
  return { tasks, dismiss, cancel, beginTileEntrance, completeTileEntrance };
}
