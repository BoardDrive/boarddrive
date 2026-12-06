/**
 * /setup — first-run setup of a self-hosted install (src/lib/setup/first-run.ts).
 *
 * Shown only while the install has no district; afterwards it sends visitors
 * to the district's login. 404 on the hosted multi-tenant product, where
 * districts are created from /platform/tenants or self-serve signup.
 */
import { Suspense } from "react";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import { isMultiTenant } from "@/lib/deployment";
import { existingDistrictSlug } from "@/lib/setup/first-run";
import { defaultTenantSlug } from "@/lib/db/single-project";
import { passwordLoginEnabled } from "@/lib/auth";
import SetupForm from "./setup-form";

export const metadata = { title: "Set up BoardDrive" };

export default function SetupPage() {
  return (
    <Suspense fallback={null}>
      <SetupGate />
    </Suspense>
  );
}

async function SetupGate() {
  await connection();
  if (isMultiTenant()) notFound();
  const slug = await existingDistrictSlug();
  if (slug) redirect(`/${slug}/login`);
  return (
    <SetupForm
      defaultSlug={defaultTenantSlug()}
      passwordLogin={passwordLoginEnabled()}
    />
  );
}
