import { NextResponse } from "next/server";
import { getTenantId } from "@/lib/tenant";

// Defined in ./types (a client-safe leaf) so paths.ts can throw it without
// dragging this module's server-only import chain into the browser bundle;
// re-exported here so server callers keep one import site.
export { MissingTenantError } from "./types";
import { MissingTenantError } from "./types";

export async function requireTenantId(): Promise<string> {
  const id = await getTenantId();
  if (!id) throw new MissingTenantError();
  return id;
}

export function missingTenantResponse(): NextResponse {
  return NextResponse.json(
    { error: "Tenant context is required for hosted file storage" },
    { status: 500 }
  );
}

export function hostedStorageUnavailableResponse(
  message = "Hosted file storage is not available for this district. Use Google Drive for its files."
): NextResponse {
  return NextResponse.json({ error: message }, { status: 503 });
}
