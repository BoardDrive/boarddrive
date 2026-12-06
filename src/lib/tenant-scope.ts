/**
 * An explicit tenant for code that runs with no URL or signed headers to read
 * one from: a server action posted to a district page. District pages skip the
 * proxy (no `x-tenant-*` headers) and a signed-out visitor has no session to
 * name a district, so `getTenantContext()` found nothing and refused.
 *
 * `getTenantContext()` checks this first. Only enter a scope with a context
 * the SERVER produced (an inline server action closes over it, and Next
 * encrypts what an action closes over) — never one built from client input.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { TenantContext } from "./tenant";

const scope = new AsyncLocalStorage<TenantContext>();

export function runWithTenantContext<T>(ctx: TenantContext, fn: () => Promise<T>): Promise<T> {
  return scope.run(ctx, fn);
}

export function scopedTenantContext(): TenantContext | undefined {
  return scope.getStore();
}
