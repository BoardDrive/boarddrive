"use client";

import { useParams } from "next/navigation";
import ItemEditLoader from "@/app/(app)/meetings/[id]/items/[itemId]/item-edit-loader";

/**
 * The item editor, unmodified — same reasoning as the agenda editor page next
 * door. Its `/demo/api/meetings/:id/items/:itemId/edit-data` fetch is answered
 * by the shim from the browser's copy of the agenda.
 */
export default function DemoItemEditorPage() {
  const { id, itemId } = useParams<{ id: string; itemId: string }>();
  return <ItemEditLoader id={id} itemId={itemId} />;
}
