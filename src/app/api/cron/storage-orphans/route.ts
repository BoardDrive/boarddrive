import { NextRequest, NextResponse } from "next/server";
import { and, inArray } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { cronAuthorized } from "@/lib/cron-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { HOSTED_KEY_SOURCES } from "@/lib/storage/hosted-key-columns";
import { incomingPrefix } from "@/lib/storage/paths";
import { tenantHostedStorageAvailable, tenantStore, type HostedStore } from "@/lib/storage/tenant-store";

const MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Scheduled daily by vercel.json. The sweep walks every district's bucket in
// turn, so it grows with the fleet; a timeout would look like a sweep that
// quietly stopped reclaiming anything.
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const control = getControlDb();
  const registry = await control.query.tenants.findMany({
    columns: { id: true },
  });

  const cutoff = Date.now() - MAX_AGE_MS;
  let scanned = 0;
  let deleted = 0;

  // Each district's uploads live in its own bucket, so the sweep walks them one
  // by one. A district with no hosted storage (a Neon region without object
  // storage) has nothing to sweep.
  for (const tenant of registry) {
    let store: HostedStore;
    let listed: { key: string; uploadedAt: Date }[];
    try {
      if (!(await tenantHostedStorageAvailable(tenant.id))) continue;
      store = await tenantStore(tenant.id);
      listed = await store.listPrefix(incomingPrefix(tenant.id));
    } catch (err) {
      console.error(`[/api/cron/storage-orphans] list failed for ${tenant.id}:`, err);
      continue;
    }
    const stale = listed.filter((b) => b.uploadedAt.getTime() < cutoff);
    scanned += stale.length;
    if (stale.length === 0) continue;

    let db;
    try {
      db = await getTenantDb(tenant.id);
    } catch (err) {
      console.error(`[/api/cron/storage-orphans] tenant db failed for ${tenant.id}:`, err);
      continue;
    }

    const keys = stale.map((b) => b.key);
    const used = new Set<string>();
    try {
      for (let i = 0; i < keys.length; i += 200) {
        const chunk = keys.slice(i, i + 200);
        // Driven off HOSTED_KEY_SOURCES rather than an inline list: a table with
        // a storage_key missing from that list would have its objects swept a day
        // after upload. See the note there.
        const results = await Promise.all(
          HOSTED_KEY_SOURCES.map(({ table, column, stillClaimed }) =>
            db
              .select({ storageKey: column })
              .from(table)
              .where(stillClaimed ? and(inArray(column, chunk), stillClaimed()) : inArray(column, chunk))
          )
        );
        for (const rows of results) {
          for (const row of rows) if (row.storageKey) used.add(row.storageKey);
        }
      }
    } catch (err) {
      // Without a complete in-use set nothing here is provably orphaned, so this
      // district deletes nothing — and the rest of the fleet is still swept.
      console.error(`[/api/cron/storage-orphans] in-use lookup failed for ${tenant.id}:`, err);
      continue;
    }

    for (const object of stale) {
      if (used.has(object.key)) continue;
      try {
        await store.delete(object.key);
        deleted += 1;
      } catch (err) {
        console.error(`[/api/cron/storage-orphans] delete failed ${object.key}:`, err);
      }
    }
  }

  return NextResponse.json({ data: { scanned, deleted } });
}

export const POST = GET;
