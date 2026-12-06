"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useRole } from "@/lib/role-context";
import { signalRoutePageReady } from "@/lib/route-skeleton";
import {
  changeTiming,
  formatUsd,
  FREE_PLAN,
  planLabel,
  type BillingInterval,
} from "@/lib/billing/plans";
import type { Plan } from "@/lib/types";
import { FadeIn } from "@/components/fade-in";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import { Loader2 } from "lucide-react";
import ConfirmDialog from "@/components/confirm-dialog";

interface Quote {
  plan: Plan;
  annualCents: number;
  monthlyCents: number;
}

interface Summary {
  configured: boolean;
  plan: Plan;
  interval: BillingInterval | null;
  status: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  hasSubscription: boolean;
  planLocked: boolean;
  pending: { plan: Plan; interval: BillingInterval | null; effectiveAt: string | null } | null;
  pricingGroup: { name: string } | null;
  quotes: Quote[];
}

/**
 * What each choice is actually for, in a business office's terms. There is
 * one paid plan, and it includes everything.
 *
 * Keyed loosely rather than as `Record<Plan, string>`: a plan with no blurb
 * should show no blurb rather than fail to compile.
 */
const PLAN_BLURBS: Partial<Record<Plan, string>> = {
  FREE: "Unlimited drafts and one released meeting, with the Minute Maker and quality reviews on it.",
  CORE_PORTAL_PRO:
    "Everything: the agenda builder, templates, uploads, agenda and packet PDFs, minutes and a board portal; " +
    "the public portal with agenda pages, documents and a searchable archive; and the Minute Maker, " +
    "quality reviews, Google Drive sync and the policy library.",
};

function formatDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export default function BillingPage() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { tenantSlug } = useRole();
  const prefix = useMemo(() => (tenantSlug ? `/${tenantSlug}` : ""), [tenantSlug]);

  const [summary, setSummary] = useState<Summary | null>(null);
  const [loaded, setLoaded] = useState(false);
  // The panel paints as one thing or not at all: the header used to arrive
  // ahead of the content and sit above a loading line, so a cold open read as
  // three separate paints. The gate also holds the mark once it appears, so a
  // load that lands a moment later cannot flash it. See settings-panel-loading.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(loaded);
  const [interval, setInterval] = useState<BillingInterval>("year");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    signalRoutePageReady(pathname);
  }, [pathname]);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${prefix}/api/billing`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not load billing.");
      setSummary(json.summary as Summary);
      if (json.summary?.interval) setInterval(json.summary.interval);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load billing.");
    } finally {
      setLoaded(true);
    }
  }, [prefix]);

  useEffect(() => {
    void load();
  }, [load]);

  // Stripe sends the superuser back here after Checkout. The webhook is what
  // actually grants the plan, and it can land a moment after the redirect —
  // so say "processing" rather than showing a stale tier as if nothing happened.
  useEffect(() => {
    const checkout = searchParams.get("checkout");
    if (checkout === "success") {
      setNotice("Payment received. Your new plan appears here as soon as Stripe confirms it — refresh in a moment if it hasn't updated.");
    } else if (checkout === "cancelled") {
      setNotice("Checkout was cancelled. Nothing has been charged.");
    }
  }, [searchParams]);

  async function post(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const res = await fetch(`${prefix}/api${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((json as { error?: string }).error || "Something went wrong.");
    return json as Record<string, unknown>;
  }

  /**
   * An action that hands the browser to Stripe resolves "leaving": the button
   * then stays busy until the page actually unloads, instead of re-enabling in
   * the gap between setting location.href and the navigation landing.
   */
  async function run(key: string, action: () => Promise<void | "leaving">): Promise<boolean> {
    setBusy(key);
    setError(null);
    setNotice(null);
    let leaving = false;
    let ok = true;
    try {
      leaving = (await action()) === "leaving";
    } catch (err) {
      ok = false;
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      if (!leaving) setBusy(null);
    }
    return ok;
  }

  // Coming back to this page from Stripe with the Back button restores it from
  // the browser's cache with a button still busy; nothing is running any more.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy(null);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // Upgrade / Downgrade / Cancel change an existing subscription in one click:
  // an upgrade bills immediately and a cancellation ends the plan, so they ask
  // first. Subscribing does not — it hands off to Stripe Checkout, which is
  // itself the confirmation.
  const [confirming, setConfirming] = useState<{ quote: Quote; kind: "upgrade" | "downgrade" | "cancel" } | null>(null);

  const startCheckout = (plan: Plan) =>
    run(`checkout:${plan}`, async () => {
      const { url } = await post("/billing/checkout", { plan, interval });
      window.location.href = url as string;
      return "leaving";
    });

  const change = (plan: Plan) =>
    run(`change:${plan}`, async () => {
      const json = await post("/billing/change-plan", { plan, interval });
      const result = json.change as { effective: string; effectiveAt: string | null };
      setNotice(
        result.effective === "now"
          ? `You're on ${planLabel(plan)} now. Stripe has prorated the difference on your next invoice.`
          : `${planLabel(plan)} takes effect on ${formatDate(result.effectiveAt)}. Nothing changes before then.`
      );
      await load();
    });

  const cancelPending = () =>
    run("cancel-pending", async () => {
      await post("/billing/cancel-change");
      setNotice("The scheduled change has been called off. Your plan stays as it is.");
      await load();
    });

  const openPortal = () =>
    run("portal", async () => {
      const { url } = await post("/billing/portal");
      window.location.href = url as string;
      return "leaving";
    });

  const current = summary?.plan ?? FREE_PLAN;
  const priceFor = (q: Quote) => (interval === "year" ? q.annualCents : q.monthlyCents);
  // A district with a live subscription changes it; anyone else checks out.
  const subscribed = !!summary?.hasSubscription && summary.status !== "canceled";

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
      {!loadPending && (
        <FadeIn y={-8} className="mb-8">
          <h1
            className="font-semibold tracking-tight heading-accent"
            style={{
              fontFamily: "var(--font-display)",
              color: "var(--primary-900)",
              fontSize: "clamp(1.75rem, 5vw, 2.25rem)",
            }}
          >
            Plan &amp; Billing
          </h1>
          <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
            One plan with everything included. Annual billing is one invoice a year; monthly is
            billed every month at a slightly higher yearly total.
          </p>
        </FadeIn>
      )}

      {loadPending ? (
        <SettingsPanelLoading visible={loaderVisible} />
      ) : (
      <>

      {error && (
        <div
          role="alert"
          className="rounded-xl p-4 mb-6"
          style={{ background: "#fef2f2", border: "1px solid var(--danger)", color: "var(--danger)" }}
        >
          <span style={{ fontSize: "0.9375rem" }}>{error}</span>
        </div>
      )}

      {notice && (
        <div
          className="rounded-xl p-4 mb-6"
          style={{
            background: "var(--success-bg, #f0fdf4)",
            border: "1px solid var(--success)",
            color: "var(--success)",
          }}
        >
          <span style={{ fontSize: "0.9375rem" }}>{notice}</span>
        </div>
      )}

      {summary && !summary.configured && (
        <div
          className="rounded-xl p-4 mb-6"
          style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--text-muted)" }}
        >
          <span style={{ fontSize: "0.9375rem" }}>
            Online payment isn&rsquo;t switched on for this deployment yet. Your district is on the{" "}
            <strong>{planLabel(current)}</strong> plan — contact BoardDrive to change it.
          </span>
        </div>
      )}

      {/* ── Current status ─────────────────────────────────────────────── */}
      <FadeIn delay={0.06}
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
        <h2
          className="font-semibold tracking-widest uppercase mb-4"
          style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
        >
          Current plan
        </h2>
        <div className="flex flex-wrap items-baseline gap-3">
          <span
            className="font-semibold"
            style={{ fontSize: "1.5rem", color: "var(--primary-900)", fontFamily: "var(--font-display)" }}
          >
            {planLabel(current)}
          </span>
          {summary?.interval && (
            <span style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
              billed {summary.interval === "year" ? "annually" : "monthly"}
            </span>
          )}
          {summary?.status && summary.status !== "active" && (
            <span
              className="rounded-full px-2.5 py-0.5 font-medium"
              style={{
                fontSize: "0.75rem",
                background: summary.status === "past_due" ? "#fef2f2" : "var(--surface)",
                color: summary.status === "past_due" ? "var(--danger)" : "var(--text-muted)",
                border: "1px solid var(--border)",
              }}
            >
              {summary.status.replace(/_/g, " ")}
            </span>
          )}
        </div>

        {summary?.status === "past_due" && (
          <p className="mt-3" style={{ fontSize: "0.9375rem", color: "var(--danger)" }}>
            The last payment didn&rsquo;t go through. Update the card on file to keep your plan —
            Stripe retries automatically for a few days before the subscription ends.
          </p>
        )}

        {summary?.currentPeriodEnd && !summary.pending && (
          <p className="mt-2" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
            Renews on {formatDate(summary.currentPeriodEnd)}.
          </p>
        )}

        {summary?.pending && (
          <div
            className="mt-4 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <span style={{ fontSize: "0.9375rem", color: "var(--text)" }}>
              {summary.pending.plan === FREE_PLAN
                ? `Your subscription ends on ${formatDate(summary.pending.effectiveAt)} and the district moves to ${planLabel(FREE_PLAN)}.`
                : `Changing to ${planLabel(summary.pending.plan)} on ${formatDate(summary.pending.effectiveAt)}.`}
            </span>
            <button
              type="button"
              onClick={cancelPending}
              disabled={busy !== null}
              className="px-3 py-1.5 rounded-lg font-medium"
              style={{
                fontSize: "0.875rem",
                border: "1px solid var(--border)",
                background: "var(--card)",
                color: "var(--text)",
              }}
            >
              {busy === "cancel-pending" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
              {busy === "cancel-pending" ? "Working…" : "Keep current plan"}
            </button>
          </div>
        )}

        {/* An unexplained rate that differs from the published one is a call
            to the business office, so say whose it is. */}
        {summary?.pricingGroup && (
          <p className="mt-3" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
            You buy at the <strong>{summary.pricingGroup.name}</strong> rate.
          </p>
        )}

        {summary?.planLocked && (
          <p className="mt-3" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
            This district&rsquo;s plan is set by agreement with BoardDrive. Contact us to change it.
          </p>
        )}

        {summary?.hasSubscription && summary.configured && (
          <button
            type="button"
            onClick={openPortal}
            disabled={busy !== null}
            className="mt-5 px-4 py-2 rounded-lg font-medium"
            style={{
              fontSize: "0.875rem",
              border: "1px solid var(--border)",
              background: "var(--surface)",
              color: "var(--text)",
            }}
          >
            {busy === "portal" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
            {busy === "portal" ? "Opening…" : "Payment method & invoices"}
          </button>
        )}
      </FadeIn>

      {/* ── Interval toggle ────────────────────────────────────────────── */}
      {summary?.configured && !summary.planLocked && (
        <div className="flex items-center gap-2 mb-5">
          {(["year", "month"] as BillingInterval[]).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setInterval(value)}
              className="px-4 py-2 rounded-lg font-medium transition-colors"
              style={{
                fontSize: "0.875rem",
                border: `1px solid ${interval === value ? "var(--primary-500)" : "var(--border)"}`,
                background: interval === value ? "var(--primary-50, #eef2ff)" : "var(--card)",
                color: interval === value ? "var(--primary-700)" : "var(--text-muted)",
              }}
            >
              {value === "year" ? "Annual" : "Monthly"}
            </button>
          ))}
          <span className="ml-1" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
            Monthly is the annual price divided by twelve, rounded up to the dollar.
          </span>
        </div>
      )}

      {confirming && summary && (
        <ConfirmDialog
          open
          onCancel={() => setConfirming(null)}
          title={
            confirming.kind === "upgrade"
              ? `Upgrade to ${planLabel(confirming.quote.plan)}?`
              : confirming.kind === "cancel"
                ? "Cancel your subscription?"
                : `Change to ${planLabel(confirming.quote.plan)} at renewal?`
          }
          description={(() => {
            const ends = summary.currentPeriodEnd
              ? formatDate(summary.currentPeriodEnd)
              : "the end of your current billing period";
            if (confirming.kind === "upgrade") {
              return (
                <>
                  Your district moves to {planLabel(confirming.quote.plan)} right away. Stripe prorates the
                  rest of your billing period, so the difference is added to your next invoice. After that
                  you pay {formatUsd(priceFor(confirming.quote))} {interval === "year" ? "per year" : "per month"}.
                </>
              );
            }
            if (confirming.kind === "cancel") {
              return (
                <>
                  Your subscription ends on {ends} and the district moves to {planLabel(FREE_PLAN)}. You keep{" "}
                  {planLabel(current)} until then, and can call the change off from this page before it happens.
                </>
              );
            }
            return (
              <>
                Takes effect on {ends}. You keep {planLabel(current)} until then, and can call the change off from
                this page before it happens. Anything not in {planLabel(confirming.quote.plan)} turns off when it
                takes effect.
              </>
            );
          })()}
          confirmLabel={
            confirming.kind === "upgrade" ? "Upgrade now" : confirming.kind === "cancel" ? "Cancel subscription" : "Change at renewal"
          }
          cancelLabel={confirming.kind === "cancel" ? "Keep my plan" : "Not now"}
          confirmTone={confirming.kind === "cancel" ? "destructive" : "default"}
          tone={confirming.kind === "cancel" ? "destructive" : "primary"}
          busyLabel="Updating your plan…"
          onConfirm={async () => {
            // Stay open on failure so the reason shows here, beside the choice.
            if (await change(confirming.quote.plan)) setConfirming(null);
          }}
        >
          {error && (
            <p
              role="alert"
              className="rounded-lg px-3 py-2.5 text-sm"
              style={{ background: "var(--danger-bg)", color: "var(--danger)" }}
            >
              {error}
            </p>
          )}
        </ConfirmDialog>
      )}

      {/* ── Plans ──────────────────────────────────────────────────────── */}
      {summary?.configured && (
        <div className="grid gap-4 md:grid-cols-2">
          {summary.quotes.map((quote) => {
            // The same rule the server applies (changeTiming): adding is now,
            // removing waits for period end, the same thing twice is nothing.
            const timing = subscribed
              ? changeTiming(current, summary.interval, quote.plan, interval)
              : quote.plan === FREE_PLAN || quote.plan === current
                ? "none"
                : "now";
            const isCurrent = quote.plan === current && (!subscribed || timing === "none");
            const isUpgrade = timing === "now";
            const pendingHere = summary.pending?.plan === quote.plan;
            // Every quoted plan is on sale — the API only quotes SOLD_PLANS —
            // so what stands between a district and a plan is a pinned plan,
            // already being on it, or a change already scheduled.
            const actionable = !summary.planLocked && timing !== "none" && !pendingHere;

            return (
              <div
                key={quote.plan}
                className="rounded-xl p-5 flex flex-col"
                style={{
                  background: "var(--card)",
                  border: `1px solid ${isCurrent ? "var(--primary-500)" : "var(--border-light)"}`,
                  boxShadow: "var(--shadow-sm)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="font-semibold"
                    style={{ fontSize: "1.125rem", color: "var(--primary-900)" }}
                  >
                    {planLabel(quote.plan)}
                  </span>
                  {isCurrent && (
                    <span
                      className="rounded-full px-2.5 py-0.5 font-medium"
                      style={{
                        fontSize: "0.6875rem",
                        background: "var(--primary-50, #eef2ff)",
                        color: "var(--primary-700)",
                      }}
                    >
                      Current
                    </span>
                  )}
                </div>

                <div className="mt-3 flex items-baseline gap-2">
                  <span
                    className="font-semibold"
                    style={{ fontSize: "1.75rem", color: "var(--text)", fontFamily: "var(--font-display)" }}
                  >
                    {formatUsd(priceFor(quote))}
                  </span>
                  <span style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
                    {quote.annualCents === 0 ? "" : interval === "year" ? "/ year" : "/ month"}
                  </span>
                </div>

                <p className="mt-2 grow" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
                  {PLAN_BLURBS[quote.plan] ?? ""}
                </p>

                <div className="mt-4">
                  {pendingHere && (
                    <span style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
                      Scheduled for {formatDate(summary.pending?.effectiveAt ?? null)}
                    </span>
                  )}

                  {actionable && (
                    <button
                      type="button"
                      onClick={() => {
                        if (subscribed) {
                          setError(null);
                          setConfirming({
                            quote,
                            kind: isUpgrade ? "upgrade" : quote.plan === FREE_PLAN ? "cancel" : "downgrade",
                          });
                        } else {
                          void startCheckout(quote.plan);
                        }
                      }}
                      disabled={busy !== null}
                      className="px-4 py-2 rounded-lg font-medium"
                      style={{
                        fontSize: "0.875rem",
                        border: "1px solid var(--primary-500)",
                        background: isUpgrade ? "var(--primary-500)" : "var(--card)",
                        color: isUpgrade ? "#ffffff" : "var(--primary-700)",
                      }}
                    >
                      {busy === `change:${quote.plan}` || busy === `checkout:${quote.plan}`
                        ? "Working…"
                        : !subscribed
                          ? "Subscribe"
                          : isUpgrade
                            ? "Upgrade"
                            : quote.plan === FREE_PLAN
                              ? "Cancel subscription"
                              : "Change at renewal"}
                    </button>
                  )}
                </div>

                {actionable && !isUpgrade && subscribed && (
                  <p className="mt-2" style={{ fontSize: "0.75rem", color: "var(--text-light)" }}>
                    Takes effect at the end of your current billing period — you keep what you paid
                    for until then.
                  </p>
                )}
                {actionable && isUpgrade && subscribed && (
                  <p className="mt-2" style={{ fontSize: "0.75rem", color: "var(--text-light)" }}>
                    Takes effect immediately. Stripe prorates the rest of your billing period.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
      </>
      )}
    </div>
  );
}
