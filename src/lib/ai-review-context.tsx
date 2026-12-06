"use client";

import { parseReleasedMeeting, type ReleasedMeetingRef } from "@/lib/released-meeting";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import type {
  FeedbackAck,
  FeedbackFinding,
  FeedbackMeetingDetails,
  FeedbackResponse,
} from "@/lib/ai-review-types";
import { readSseFrames } from "@/lib/sse-frames";
import { LEFT_DOCK_SHELL_PAD } from "@/lib/use-left-dock-push";

/**
 * Agenda editor surfaces that may keep the quality-review / quick-nav drawers
 * open. Dashboard, archive, the public viewer, etc. are outside this — leaving
 * here must close those drawers (they live in the root shell, so a page
 * unmount does not take them with it).
 *
 * Product and demo alike: /edit and /items/… (same gate as the quick-nav
 * mount).
 */
export function isAgendaEditorSurface(pathname: string): boolean {
  return /\/(edit|items)(\/|$)/.test(pathname);
}

/** Sidebar tile visibility during modal → tile handoff animation (same 3-state as DownloadTask). */
export type AiReviewTileEntrance = "shown" | "deferred" | "entering";

export interface AiReviewTask {
  id: string;
  meetingId: string;
  prefix: string;
  status: "generating" | "done" | "error";
  /**
   * While `status` is "generating" this holds the findings streamed so far,
   * with an empty `summary`/`generatedAt` — provisional, and replaced wholesale
   * by the server's stored review when the run finishes. Consumers must treat
   * it as complete only once `status` is "done".
   */
  data: FeedbackResponse | null;
  error: string | null;
  /** Where to buy the plan, when the refusal was a plan lock. */
  upgradeUrl?: string | null;
  /** FREE: the meeting holding the district's one release, when that is why it was refused. */
  releasedMeeting?: ReleasedMeetingRef | null;
  tileEntrance: AiReviewTileEntrance;
}

export interface StartReviewOptions {
  /** Wait for the modal shrink before showing the sidebar tile. */
  deferTileEntrance?: boolean;
}

interface OpenRequest {
  taskId: string;
  task: AiReviewTask;
}

/** Slide-out review panel target. Lives at the root so the panel survives
    navigation between the meeting editor and individual item edit pages. */
export interface ReviewPanelState {
  meetingId: string;
  prefix: string;
  initialData: FeedbackResponse | null;
  /**
   * Opened by swapping straight from the other left drawer, so it should
   * appear in place rather than slide in. Trading one drawer for the other is
   * one movement; playing a close and then an open makes it look like two.
   */
  instant: boolean;
}

interface AiReviewContextValue {
  tasks: AiReviewTask[];
  startReview(meetingId: string, prefix: string, opts?: StartReviewOptions): void;
  dismiss(id: string): void;
  /** Start the dot → expand animation for the most recent deferred task. */
  beginTileEntrance(taskId?: string): void;
  completeTileEntrance(taskId: string): void;
  /** Called from a tile click to signal the review panel to open. */
  requestOpen(taskId: string): void;
  openRequest: OpenRequest | null;
  clearOpenRequest(): void;
  panel: ReviewPanelState | null;
  /**
   * True once the review panel chunk has been warmed and should stay mounted.
   * Keeps Agenda → AI Review swaps from waiting on dynamic() first paint.
   */
  panelPrimed: boolean;
  /** Keep the review panel component mounted after its chunk has loaded. */
  primePanel(): void;
  openPanel(
    meetingId: string,
    prefix: string,
    initialData?: FeedbackResponse | null,
    opts?: { instant?: boolean },
  ): void;
  closePanel(): void;
  /**
   * Close with the panel's slide-out when it is mounted; falls back to an
   * immediate closePanel otherwise. The item-editor edge tab uses this so the
   * tabs ride back with the panel instead of vanishing mid-slide.
   */
  closePanelAnimated(): void;
  /** Panel registers its animated close; cleared on unmount. */
  setAnimatedClose(handler: (() => void) | null): void;
}

const AiReviewContext = createContext<AiReviewContextValue>({
  tasks: [],
  startReview: () => {},
  dismiss: () => {},
  beginTileEntrance: () => {},
  completeTileEntrance: () => {},
  requestOpen: () => {},
  openRequest: null,
  clearOpenRequest: () => {},
  panel: null,
  panelPrimed: false,
  primePanel: () => {},
  openPanel: () => {},
  closePanel: () => {},
  closePanelAnimated: () => {},
  setAnimatedClose: () => {},
});

export const TILE_EXPAND_MS = 350;

/** Width of the review slide-out (matches w-[440px] in quality-review-panel). */
export const REVIEW_PANEL_WIDTH = 440;
/**
 * Width of the side-panel rail (edge-tab.tsx): a tile of its own beside the
 * nav, its buttons an icon over a label of up to two lines. A drawer it opens
 * joins onto its right edge, so the nav adds the rail and its gutter to
 * `--sidebar-width` and `--panel-dock-left`.
 */
export const EDGE_TAB_RAIL_WIDTH = 76;
/** Gap between the nav and the rail tile — the drawers' own 16px inset. */
export const EDGE_TAB_RAIL_GUTTER = 16;
/** Where the nav draws the rail; pages portal their buttons into it. */
export const SIDE_RAIL_HOST_ID = "side-panel-rail";
/**
 * `md:p-4` on the drawer shell — the panel box starts this far past
 * `--panel-dock-left`, so the tabs (on the panel's right edge) sit this far
 * past a dock claim that only counted the panel's own width.
 */
export { LEFT_DOCK_SHELL_PAD };
/** Width to register with the left dock so page content clears the panel. A
 *  rail sheet's right edge is where the page's margin begins — no gutter of its
 *  own, so the only space beside it is the page's own padding. The side-panel
 *  rail is the nav's, not the panel's. */
export function leftDockContentWidth(panelWidth: number): number {
  return panelWidth;
}
/** Icon-only nav rail width while the review panel is open. */
export const NAV_RAIL_WIDTH = 64;

/**
 * Vertical offset of the side-panel rail's first button below the top of the
 * drawer shell's inset (the rail itself starts at the banner, 16px higher) — both drawers share this one constant
 * rather than each page measuring its own heading row, which is what let the
 * two drift out of sync in the first place.
 *
 * 27px puts the top of the first tab level with the top of the page's back
 * arrow on Edit Agenda and Edit Item: the drawer shell starts 16px (`md:p-4`)
 * below the banner and the back arrow 43px, both measured from the same
 * place, so the tabs read as part of the page's top row. With a drawer out
 * the tab sits beside the drawer's header, outside the drawer, so nothing
 * overlaps it.
 */
// The three drawers beside the rail (agenda quick view, quality review, the
// minutes drawers) start 43px below the banner (`md:pt-[43px]`, i.e.
// LEFT_DOCK_SHELL_PAD + EDGE_TAB_TOP_PX) rather than 16px, so the rail's first
// button, the open sheet's top edge and the page's back tile share one line.
export const EDGE_TAB_TOP_PX = 27;

/** Provisional response wrapping the findings received so far. */
function partialResponse(
  meetingId: string,
  findings: FeedbackFinding[],
  acks: FeedbackAck[],
  meeting: FeedbackMeetingDetails | null,
): FeedbackResponse {
  return {
    meetingId,
    content: { summary: "", findings },
    acks,
    model: null,
    generatedAt: "",
    meeting,
  };
}

/**
 * App-level AI review manager. Mounted in the root layout so the background
 * fetch survives navigation while the user waits for the generation.
 *
 * The run is requested as SSE so findings can be rendered as the model
 * produces them. A server that answers with JSON instead — an older deploy, or
 * a proxy that will not pass an event stream — is handled by the same code
 * path, just with every finding arriving at once at the end.
 */
export function AiReviewProvider({ children }: { children: ReactNode }) {
  const [tasks, setTasks] = useState<AiReviewTask[]>([]);
  const [openRequest, setOpenRequest] = useState<OpenRequest | null>(null);
  const [panel, setPanel] = useState<ReviewPanelState | null>(null);
  const [panelPrimed, setPanelPrimed] = useState(false);
  const abortRef = useRef<Map<string, AbortController>>(new Map());
  const pathname = usePathname();
  const onEditorSurface = isAgendaEditorSurface(pathname);
  const wasEditorSurface = useRef(onEditorSurface);

  // The panel is mounted in AppShell so it can stay open across edit ↔ item.
  // That also means X-to-dashboard unmounts the meeting layout without
  // unmounting this provider — close here when we leave the editor tree.
  // Only on a true editor → elsewhere transition, so a sidebar tile can
  // still reopen the review from the dashboard.
  useEffect(() => {
    if (wasEditorSurface.current && !onEditorSurface) setPanel(null);
    wasEditorSurface.current = onEditorSurface;
  }, [onEditorSurface]);

  const primePanel = useCallback(() => setPanelPrimed(true), []);

  const openPanel = useCallback(
    (
      meetingId: string,
      prefix: string,
      initialData?: FeedbackResponse | null,
      opts?: { instant?: boolean },
    ) => {
      setPanelPrimed(true);
      setPanel({
        meetingId,
        prefix,
        initialData: initialData ?? null,
        instant: opts?.instant === true,
      });
    },
    [],
  );

  const closePanel = useCallback(() => setPanel(null), []);

  const animatedCloseRef = useRef<(() => void) | null>(null);
  const setAnimatedClose = useCallback((handler: (() => void) | null) => {
    animatedCloseRef.current = handler;
  }, []);
  const closePanelAnimated = useCallback(() => {
    if (animatedCloseRef.current) animatedCloseRef.current();
    else closePanel();
  }, [closePanel]);

  const remove = useCallback((id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
    abortRef.current.delete(id);
  }, []);

  const dismiss = useCallback((id: string) => remove(id), [remove]);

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

  const requestOpen = useCallback((taskId: string) => {
    setTasks((prev) => {
      const task = prev.find((t) => t.id === taskId);
      if (task) setOpenRequest({ taskId, task });
      return prev;
    });
  }, []);

  const clearOpenRequest = useCallback(() => setOpenRequest(null), []);

  const startReview = useCallback(
    (meetingId: string, prefix: string, opts?: StartReviewOptions) => {
      const id = crypto.randomUUID();

      setTasks((prev) => [
        ...prev,
        {
          id,
          meetingId,
          prefix,
          status: "generating",
          data: null,
          error: null,
          tileEntrance: opts?.deferTileEntrance
            ? ("deferred" as const)
            : ("shown" as const),
        },
      ]);

      const controller = new AbortController();
      abortRef.current.set(id, controller);

      const patch = (change: Partial<AiReviewTask>) =>
        setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...change } : t)));
      const fail = (error: string, upgradeUrl?: string | null, releasedMeeting?: ReleasedMeetingRef | null) =>
        patch({ status: "error", error, upgradeUrl: upgradeUrl ?? null, releasedMeeting: releasedMeeting ?? null });

      void (async () => {
        try {
          const res = await fetch(`${prefix}/api/meetings/${meetingId}/feedback`, {
            method: "POST",
            headers: { Accept: "text/event-stream" },
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            fail(body.error ?? `Request failed (${res.status})`, body.upgradeUrl, parseReleasedMeeting(body.releasedMeeting));
            return;
          }

          const streaming =
            res.body != null &&
            (res.headers.get("content-type") ?? "").includes("text/event-stream");

          if (!streaming) {
            const body = await res.json();
            patch({ status: "done", data: body.data ?? null });
            return;
          }

          const findings: FeedbackFinding[] = [];
          let acks: FeedbackAck[] = [];
          let meeting: FeedbackMeetingDetails | null = null;
          let settled = false;

          for await (const frame of readSseFrames(res.body!)) {
            if (controller.signal.aborted) return;
            if (frame.event === "start") {
              const start = frame.data as {
                acks?: FeedbackAck[];
                meeting?: FeedbackMeetingDetails | null;
              };
              acks = start.acks ?? [];
              meeting = start.meeting ?? null;
              patch({ data: partialResponse(meetingId, [], acks, meeting) });
            } else if (frame.event === "finding") {
              findings.push(frame.data as FeedbackFinding);
              patch({ data: partialResponse(meetingId, [...findings], acks, meeting) });
            } else if (frame.event === "done") {
              settled = true;
              patch({
                status: "done",
                data: (frame.data as { data?: FeedbackResponse }).data ?? null,
              });
            } else if (frame.event === "error") {
              settled = true;
              fail(
                (frame.data as { error?: string }).error ?? "Could not generate feedback",
              );
            }
          }

          // The stream ended without saying how it went — the function was
          // killed, or the connection dropped. Whatever partial list is on
          // screen was never saved, so this is a failure, not a result.
          if (!settled && !controller.signal.aborted) {
            fail("The review stopped before it finished. Please try again.");
          }
        } catch (err) {
          if (controller.signal.aborted) return;
          fail(err instanceof Error ? err.message : "Could not generate feedback");
        } finally {
          abortRef.current.delete(id);
        }
      })();
    },
    [],
  );

  return (
    <AiReviewContext.Provider
      value={{
        tasks,
        startReview,
        dismiss,
        beginTileEntrance,
        completeTileEntrance,
        requestOpen,
        openRequest,
        clearOpenRequest,
        panel,
        panelPrimed,
        primePanel,
        openPanel,
        closePanel,
        closePanelAnimated,
        setAnimatedClose,
      }}
    >
      {children}
    </AiReviewContext.Provider>
  );
}

export function useAiReviewContext(): AiReviewContextValue {
  return useContext(AiReviewContext);
}
