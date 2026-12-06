"use client";

import Link from "next/link";
import type { ReleasedMeetingRef } from "@/lib/released-meeting";

/**
 * The "where do I go from here" half of a plan refusal: a link to the meeting
 * that holds a Free district's one release, and one to the page that sells the
 * upgrade. Either may be absent; renders nothing when both are.
 */
export default function RefusalLinks({
  releasedMeeting,
  upgradeUrl,
  className,
}: {
  releasedMeeting?: ReleasedMeetingRef | null;
  upgradeUrl?: string | null;
  className?: string;
}) {
  if (!releasedMeeting && !upgradeUrl) return null;
  return (
    <span className={className ?? "mt-1 flex flex-wrap gap-x-4 gap-y-1"}>
      {releasedMeeting && (
        <Link href={releasedMeeting.url} className="font-semibold underline">
          Open the released meeting
        </Link>
      )}
      {upgradeUrl && (
        <Link href={upgradeUrl} className="font-semibold underline">
          See plans and upgrade
        </Link>
      )}
    </span>
  );
}
