"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";

import AgendaViewerClient from "@/app/(app)/meetings/[id]/agenda-viewer-client";
import { Button } from "@/components/ui/button";
import { createApi } from "@/lib/api-client";
import { useTenantApiSlug } from "@/lib/use-tenant-api-prefix";
import { signalRoutePageReady } from "@/lib/route-skeleton";
import type { Meeting } from "@/lib/types";

/**
 * Immersive agenda viewer for the demo — the same AgendaViewerClient the
 * product renders after Publish / View.
 *
 * The real `/meetings/[id]` page is a server component that reads the tenant
 * DB. Here the meeting lives in the browser, so we load it through the shim
 * (`GET /demo/api/meetings/:id`) and hand the full graph to the viewer with
 * `initialLoadedSectionId: null` — every section is already populated, so the
 * viewer's section-hydration fetch has nothing to do and every section counts
 * as loaded (`initialLoadedIds` in viewer/use-section-hydration.ts). That
 * second half is what the viewer needs to render items rather than sit on
 * "Loading section…", so do not read the null as "nothing loaded yet".
 */
export default function DemoMeetingViewerPage() {
  const { id } = useParams<{ id: string }>();
  const pathname = usePathname();
  const tenantSlug = useTenantApiSlug();
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    let cancelled = false;
    createApi(tenantSlug)
      .meetings.get(id)
      .then((m) => {
        if (!cancelled) setMeeting(m);
      })
      .catch(() => {
        if (!cancelled) setNotFound(true);
      });
    return () => {
      cancelled = true;
    };
  }, [id, tenantSlug]);

  useEffect(() => {
    if (meeting || notFound) signalRoutePageReady(pathname);
  }, [meeting, notFound, pathname]);

  if (notFound) {
    return (
      <div className="mx-auto max-w-xl px-6 py-20 text-center">
        <h1 className="text-xl font-semibold" style={{ color: "var(--text)" }}>
          Meeting not found
        </h1>
        <p className="mt-3 text-[15px]" style={{ color: "var(--text-muted)" }}>
          This demo agenda may have been reset. Open the builder again to start
          over.
        </p>
        <div className="mt-8 flex justify-center">
          <Button asChild>
            <Link href="/demo">Back to the agenda</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (!meeting) return null;

  return (
    <AgendaViewerClient
      meeting={meeting}
      initialLoadedSectionId={null}
      hasMinutes={false}
      publicAgendaEnabled={true}
      // The demo's files live in the visitor's browser; there is nothing at a
      // public URL for DocAccess to fetch.
      docAccessEnabled={false}
      viewerFont="notes"
    />
  );
}
