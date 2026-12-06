"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useRole } from "@/lib/role-context";
import { useMeetingGuide } from "@/lib/meeting-guide-context";
import { DEMO_SLUG, isDemoPath } from "@/lib/demo/constants";
import { MEETING_GUIDE_ROLES, guideMeetingId } from "@/lib/meeting-guide/steps";
import MeetingGuideBeacon from "./meeting-guide-beacon";

const MeetingGuideShelf = dynamic(() => import("./meeting-guide-shelf"), { ssr: false });

/** Recorded in tour_completions, so the guide opens by itself only once. */
const INTRO_TOUR_ID = "meeting-guide";

/** The dashboard control that leads into the guide's pages. */
const DASHBOARD_ENTRY_TARGET = "meeting-edit-btn";

/**
 * Mounts the Meeting Guide on the pages that work on one meeting — agenda
 * editor, item editor, draft minutes, and the agenda viewer while Minutes Mode
 * is open (`guideMeetingId`) — and introduces it once to a new district.
 *
 * Drawn twice in the tree: by AppShell for a district session, and by
 * DemoChrome (`demo`) inside the demo's own RoleProvider — AppShell's has no
 * user on /demo. Each instance stands down on the other's paths.
 *
 * The introduction, for a superuser or admin on the free plan: until the guide has
 * opened once, a beacon pulses on the dashboard's Edit button, and the first
 * visit to a guide page opens the shelf by itself. Demo visitors open it
 * manually — the shelf would cover the agenda they came to try.
 */
export default function MeetingGuideMount({ demo = false }: { demo?: boolean }) {
  const pathname = usePathname();
  const { user, role, plan, tenantSlug } = useRole();
  const { minutesMode, openGuide } = useMeetingGuide();
  const onDemoPath = isDemoPath(pathname);
  const active =
    demo === onDemoPath &&
    !!user &&
    (MEETING_GUIDE_ROLES as readonly string[]).includes(role);

  const prefix = demo ? `/${DEMO_SLUG}` : tenantSlug ? `/${tenantSlug}` : "";
  const localPath =
    prefix && (pathname === prefix || pathname.startsWith(`${prefix}/`))
      ? pathname.slice(prefix.length) || "/"
      : pathname;
  const meetingId = guideMeetingId(localPath, minutesMode);
  const onDashboard = localPath === "/dashboard";

  // null until asked; only ever asked for the people the introduction is for.
  const introduce = active && !demo && plan === "FREE";
  const [introDone, setIntroDone] = useState<boolean | null>(null);
  useEffect(() => {
    if (!introduce || introDone !== null) return;
    // Bare /api/tours, like GuidedTour: the route reads the tenant from the
    // session, and on /demo the shim answers it from the visitor's copy.
    fetch(`/api/tours?tourId=${INTRO_TOUR_ID}`)
      .then((r) => (r.ok ? r.json() : { completed: true }))
      .then((d: { completed?: boolean }) => setIntroDone(!!d.completed))
      .catch(() => setIntroDone(true));
  }, [introduce, introDone]);

  const introduced = useRef(false);
  useEffect(() => {
    if (introDone !== false || introduced.current) return;
    // Minutes Mode is a meeting in progress: not the moment to open a shelf.
    if (!meetingId || minutesMode || window.innerWidth < 768) return;
    introduced.current = true;

    // Not on the first render of the page. The shelf decides whether it has to
    // push the page aside by measuring the content column while it is still
    // closed; opening it in the same breath it mounts (a meeting just created,
    // the editor still loading) made it measure a half-built layout and sit on
    // top of the agenda. Wait for the page's column to exist, then a beat for
    // the shelf to mount closed and measure — and give up waiting after a few
    // seconds, since a page with no column is pushed regardless.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let opened = false;
    const startedAt = Date.now();
    const openWhenSettled = () => {
      const ready = !!document.querySelector("[data-content-column]");
      if (!ready && Date.now() - startedAt < 4000) {
        timer = setTimeout(openWhenSettled, 150);
        return;
      }
      timer = setTimeout(() => {
        opened = true;
        openGuide();
        fetch("/api/tours", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tourId: INTRO_TOUR_ID }),
        })
          .catch(() => {})
          .finally(() => setIntroDone(true));
      }, 400);
    };
    timer = setTimeout(openWhenSettled, 0);
    return () => {
      // Navigated away before it opened: let the next guide page introduce it.
      if (timer !== undefined) clearTimeout(timer);
      if (!opened) introduced.current = false;
    };
  }, [introDone, meetingId, minutesMode, openGuide]);

  if (!active) return null;
  if (onDashboard && introDone === false) {
    return <MeetingGuideBeacon target={DASHBOARD_ENTRY_TARGET} />;
  }
  if (!meetingId) return null;
  return <MeetingGuideShelf demo={demo} meetingId={meetingId} prefix={prefix} />;
}
