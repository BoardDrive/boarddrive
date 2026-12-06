"use client";

import { useParams } from "next/navigation";
import MeetingEditLoader from "./meeting-edit-loader";

/**
 * Static client shell for the agenda editor — deliberately does NO server
 * work, so opening the editor never waits on a serverless render.
 *
 * This page used to be a server component that ran getAuthUser (a tenant-DB
 * read), tenant/plan resolution, and getToolsVisibilityConfig on every
 * navigation. All of that now rides in the single
 * /api/meetings/[id]/edit-data response, which the dashboard prefetches
 * (on idle and on hover) together with this route's JS chunks — so a click
 * on Edit hydrates from the browser instead of a fresh function invocation.
 *
 * Access control did not move to the client: MeetingEditLoader bounces
 * non-editor role claims for UX, and /api/meetings/[id]/edit-data re-reads
 * the user row from the tenant database on every call and 403s anyone
 * demoted or removed — no agenda data is reachable from this shell alone.
 */
export default function MeetingBuilderPage() {
  const { id } = useParams<{ id: string }>();
  return <MeetingEditLoader id={id} />;
}
