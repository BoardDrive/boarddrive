"use client";

import { useParams } from "next/navigation";
import ItemEditLoader from "./item-edit-loader";

/**
 * Static client shell for the item editor — deliberately does NO server
 * work, so opening the editor never waits on a serverless render.
 *
 * This page used to be a server component that ran getAuthUser, tenant
 * resolution, getMeetingById (the full meeting graph), a creator-name lookup,
 * and a Promise.all of tools config + Drive settings on every navigation. All
 * of that now rides in the single /api/meetings/[id]/items/[itemId]/edit-data
 * response, which the agenda editor prefetches (on hover/focus) together with
 * this route's JS chunks — so a click on an item swaps without a skeleton.
 *
 * Access control did not move to the client: ItemEditLoader bounces
 * non-editor role claims for UX, and the edit-data route re-reads the user
 * row from the tenant database on every call and 403s anyone demoted or
 * removed — no agenda data is reachable from this shell alone.
 */
export default function ItemEditorPage() {
  const { id, itemId } = useParams<{ id: string; itemId: string }>();
  return <ItemEditLoader id={id} itemId={itemId} />;
}
