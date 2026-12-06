"use client";

import { useCallback, useRef } from "react";
import type { PacketOptionsResponse } from "@/components/board-packet-options-modal";

/** Prefetch /packet/options when the print menu opens (shared by dashboard, edit, archive). */
export function usePacketOptionsPrefetch(prefix: string) {
  const cache = useRef<Map<string, PacketOptionsResponse>>(new Map());
  const inflight = useRef<Map<string, Promise<void>>>(new Map());

  const prefetch = useCallback(
    (meetingId: string) => {
      if (cache.current.has(meetingId)) return;
      if (inflight.current.has(meetingId)) return;
      const promise = (async () => {
        try {
          const res = await fetch(`${prefix}/api/meetings/${meetingId}/packet/options`);
          if (!res.ok) return;
          const data: PacketOptionsResponse = await res.json();
          cache.current.set(meetingId, data);
        } catch {
          // Modal falls back to its own fetch on open.
        } finally {
          inflight.current.delete(meetingId);
        }
      })();
      inflight.current.set(meetingId, promise);
    },
    [prefix],
  );

  const getPrefetched = useCallback(
    (meetingId: string) => cache.current.get(meetingId),
    [],
  );

  return { prefetch, getPrefetched };
}
