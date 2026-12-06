"use client";

import { useParams } from "next/navigation";
import MeetingEditLoader from "@/app/(app)/meetings/[id]/edit/meeting-edit-loader";

/**
 * The agenda editor, unmodified.
 *
 * This is the same loader the real /meetings/[id]/edit shell renders. It
 * fetches `${prefix}/api/meetings/${id}/edit-data`, and inside the demo the
 * prefix is `/demo` — so the shim answers it from the browser's own copy of
 * the agenda. Nothing below this line knows it is in a demo.
 */
export default function DemoMeetingBuilderPage() {
  const { id } = useParams<{ id: string }>();
  return <MeetingEditLoader id={id} />;
}
