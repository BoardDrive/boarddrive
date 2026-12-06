"use client";

/**
 * The speaker list for the minutes editor, fetched once per page.
 *
 * A context rather than a prop because the fields that use it
 * (RichTextEditor, several levels down in the Form and Cards editors) are
 * shared with every other rich-text field in the app. Outside this provider
 * `useMinutesSpeakers()` is null and those fields get no underline and no
 * "Replace with name" bubble.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useRole } from "@/lib/role-context";
import {
  MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY,
  MINUTES_SPEAKERS_SETTING_KEY,
  type MinutesSpeaker,
} from "@/lib/minutes-speakers";
import { useSettingsChanged } from "@/lib/settings-broadcast";

interface MinutesSpeakersValue {
  speakers: MinutesSpeaker[];
  phrases: string[];
  /** False until the fetch settles (either way). */
  loaded: boolean;
  /** Speaker ids picked most recently, newest first — listed first in the picker. */
  recent: string[];
  /** Record a pick, moving that speaker to the front of `recent`. */
  noteUsed: (id: string) => void;
}

/** How many recent picks the picker pulls to the top. */
const RECENT_LIMIT = 3;

// Per browser and district: a convenience, not a record. Storage can be
// missing or throw (private windows, blocked site data), so every access is
// guarded and the picker just shows no Recent group.
function recentKey(tenantSlug: string | null | undefined) {
  return `bd-minutes-recent-speakers:${tenantSlug ?? ""}`;
}

function readRecent(tenantSlug: string | null | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(recentKey(tenantSlug)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string").slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

const MinutesSpeakersContext = createContext<MinutesSpeakersValue | null>(null);

export function MinutesSpeakersProvider({ children }: { children: React.ReactNode }) {
  const { tenantSlug } = useRole();
  const [data, setData] = useState<{ speakers: MinutesSpeaker[]; phrases: string[]; loaded: boolean }>({
    speakers: [],
    phrases: [],
    loaded: false,
  });
  const [recent, setRecent] = useState<string[]>([]);

  // After mount, not in useState: the server render has no localStorage.
  useEffect(() => {
    setRecent(readRecent(tenantSlug));
  }, [tenantSlug]);

  const noteUsed = useCallback(
    (id: string) => {
      setRecent((prev) => {
        const next = [id, ...prev.filter((x) => x !== id)].slice(0, RECENT_LIMIT);
        try {
          localStorage.setItem(recentKey(tenantSlug), JSON.stringify(next));
        } catch {
          // Storage unavailable: this page still remembers until it closes.
        }
        return next;
      });
    },
    [tenantSlug]
  );

  // Bumped when the list is edited in settings (Customize Minutes, in this
  // tab or another), so the editor picks it up without a reload.
  const [version, setVersion] = useState(0);
  useSettingsChanged(
    (key) => key === MINUTES_SPEAKERS_SETTING_KEY || key === MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY,
    () => setVersion((v) => v + 1),
  );

  useEffect(() => {
    let cancelled = false;
    const prefix = tenantSlug ? `/${tenantSlug}` : "";
    fetch(`${prefix}/api/minutes/speakers`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { speakers?: MinutesSpeaker[]; phrases?: string[] } | null) => {
        if (cancelled) return;
        setData({ speakers: data?.speakers ?? [], phrases: data?.phrases ?? [], loaded: true });
      })
      .catch(() => {
        if (!cancelled) setData((v) => ({ ...v, loaded: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [tenantSlug, version]);

  const value = useMemo(() => ({ ...data, recent, noteUsed }), [data, recent, noteUsed]);
  return <MinutesSpeakersContext.Provider value={value}>{children}</MinutesSpeakersContext.Provider>;
}

export function useMinutesSpeakers(): MinutesSpeakersValue | null {
  return useContext(MinutesSpeakersContext);
}
