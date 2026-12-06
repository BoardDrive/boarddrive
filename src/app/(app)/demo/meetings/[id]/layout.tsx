"use client";

import type { ReactNode } from "react";
import MeetingIdLayout from "@/app/(app)/meetings/[id]/layout";

/**
 * Same QuickNavProvider + AgendaQuickNavMount the real meeting tree uses.
 * Without this, nothing mounts the quick-nav drawer — the edit/item pages publish into a provider
 * that does not exist above them.
 */
export default function DemoMeetingIdLayout({ children }: { children: ReactNode }) {
  return <MeetingIdLayout>{children}</MeetingIdLayout>;
}
