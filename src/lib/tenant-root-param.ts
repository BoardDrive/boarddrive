/**
 * Hands getTenantContext() (src/lib/tenant.ts) the district named by the URL
 * on pages under src/app/[tenant]/. Imported for its side effect by that root
 * layout only: `next/root-params` is refused by the compiler in the proxy,
 * route handlers and instrumentation, all of which load tenant.ts.
 */
import { tenant } from "next/root-params";
import { connection } from "next/server";
import { registerRootTenantReader } from "./tenant";

registerRootTenantReader(async () => {
  const slug = await tenant();
  // A district is resolved per request: never inside a prerender, where the
  // slug is the build's placeholder and the lookup would hit the database at
  // build time. In a request this resolves at once.
  if (slug) await connection();
  return slug;
});
