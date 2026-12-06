import { Suspense } from "react";
import { getAuthUser } from "@/lib/api-auth";
import { listPlatformTenants } from "@/lib/platform/tenant-list";
import PlatformTenantsClient from "./tenants-client";

/**
 * /platform/tenants. The district list is read here, on the server, and
 * streamed in with the page. It used to be fetched from /api/admin/tenants
 * after the client page hydrated: a second function invocation, run only once
 * the first had finished, and the most likely of the serial hops behind a slow
 * platform load.
 */
export default function PlatformTenantsPage() {
  return (
    <Suspense fallback={<DistrictsLoading />}>
      <PlatformTenantsData />
    </Suspense>
  );
}

async function PlatformTenantsData() {
  // The layout already refuses anyone but a platform admin. Layout and page
  // render concurrently, so the page checks for itself before it reads the
  // registry rather than relying on the layout having run first.
  const user = await getAuthUser();
  if (user?.role !== "PLATFORM_ADMIN") return null;

  const { data, currentSchemaHash } = await listPlatformTenants();
  return <PlatformTenantsClient initialTenants={data} initialSchemaHash={currentSchemaHash} />;
}

function DistrictsLoading() {
  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      <div
        className="rounded-xl p-8 text-center"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border-light)",
          color: "var(--text-light)",
        }}
      >
        Loading districts...
      </div>
    </div>
  );
}
