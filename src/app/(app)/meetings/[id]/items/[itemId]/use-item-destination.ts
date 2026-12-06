import { useCallback, useEffect, useState } from "react";
import type { createApi } from "@/lib/api-client";

export type DestinationMeeting = {
  id: string;
  title: string;
  date: string;
  status: "DRAFT" | "REVIEW";
};
export type DestinationSection = { id: string; title: string };

/**
 * The meeting-then-section picker behind both Move and Copy: the editable
 * meetings an item can go to, the sections of whichever one is chosen, and the
 * chosen section.
 *
 * `home` is the meeting the item is in now. Move starts there and needs no
 * fetch to list its sections; Copy never targets it and instead preselects the
 * first destination (`selectFirst`).
 */
export function useItemDestination({
  api,
  enabled,
  home,
  selectFirst = false,
}: {
  api: Pick<ReturnType<typeof createApi>, "meetings">;
  enabled: boolean;
  home?: { meetingId: string; sections: DestinationSection[] };
  selectFirst?: boolean;
}) {
  const [meetings, setMeetings] = useState<DestinationMeeting[]>([]);
  const [meetingId, setMeetingId] = useState(home?.meetingId ?? "");
  const [sections, setSections] = useState<DestinationSection[]>(home?.sections ?? []);
  const [sectionId, setSectionId] = useState("");
  const [loadingSections, setLoadingSections] = useState(false);

  const changeMeeting = useCallback(
    async (mid: string) => {
      setMeetingId(mid);
      setSectionId("");
      if (home && mid === home.meetingId) {
        setSections(home.sections);
        return;
      }
      setLoadingSections(true);
      try {
        const m = await api.meetings.get(mid);
        setSections(m.sections.map((s) => ({ id: s.id, title: s.title })));
      } catch {
        setSections([]);
      } finally {
        setLoadingSections(false);
      }
    },
    [api, home],
  );

  /** Back to the item's own meeting, nothing chosen — Move's starting point. */
  const reset = useCallback(() => {
    setSectionId("");
    setMeetingId(home?.meetingId ?? "");
    setSections(home?.sections ?? []);
  }, [home]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    api.meetings
      .moveTargets()
      .then((list) => {
        if (cancelled) return;
        setMeetings(list);
        if (selectFirst && list.length > 0) void changeMeeting(list[0].id);
      })
      .catch(() => {
        if (!cancelled) setMeetings([]);
      });
    return () => {
      cancelled = true;
    };
    // Fetched once per enablement; `api` and `changeMeeting` are stable for a
    // given editor and re-running on them would refetch the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  return { meetings, meetingId, sections, sectionId, setSectionId, loadingSections, changeMeeting, reset };
}
