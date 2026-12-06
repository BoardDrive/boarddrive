"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Card,
  Field,
  SecretInput,
  TextInput,
  usePlatformSettings,
  SaveErrorBanner,
  useVisibleSecrets,
} from "../../settings/_shared";
import { BillingTabs } from "../_shared";
import {
  dollarsToCents,
  PricingGroups,
  type GroupCatalogEntry,
  type PricingGroup,
  type TenantRow,
} from "../_pricing-groups";
import {
  SOLD_ITEMS,
  formatUsd,
  ITEM_LABELS,
  monthlyCentsFromAnnual,
  type BillingItem,
} from "@/lib/billing/plans";
import { Loader2 } from "lucide-react";

const stripeKeys = ["stripeSecretKey", "stripeWebhookSecret"];

/** Same palette as the Services dashboard's health pills (src/components/services-status-panel.tsx). */
const WEBHOOK_HEALTH_COLOR: Record<WebhookCheck["health"], string> = {
  error: "var(--danger)",
  warning: "var(--warning)",
  ok: "var(--success)",
  unknown: "var(--text-light)",
};

interface CatalogEntry {
  item: BillingItem;
  interval: "month" | "year";
  unitAmount: number;
  priceId: string | null;
}

interface WebhookCheck {
  health: "ok" | "warning" | "error" | "unknown";
  detail: string;
}

interface BillingConfig {
  configured: boolean;
  testMode: boolean | null;
  webhookCheck: WebhookCheck;
  pricing: Record<BillingItem, number>;
  catalog: CatalogEntry[];
  groups: PricingGroup[];
  groupCatalog: GroupCatalogEntry[];
  stale: boolean;
}

export default function PlatformBillingPage() {
  const { val, setVal, envOf, isDirty, handleSave, savingSection, failedSection, savedSection, loaded, saveError } = usePlatformSettings();
  const { visible: visibleSecrets, toggle: toggleSecret } = useVisibleSecrets();

  const [config, setConfig] = useState<BillingConfig | null>(null);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [configRes, tenantRes] = await Promise.all([
        fetch("/api/platform/billing"),
        fetch("/api/admin/tenants"),
      ]);
      if (configRes.ok) {
        const json = (await configRes.json()) as BillingConfig;
        setConfig(json);
        const next: Record<string, string> = {};
        for (const item of SOLD_ITEMS) {
          next[item] = (json.pricing[item] / 100).toFixed(2).replace(/\.00$/, "");
        }
        setPrices(next);
      }
      if (tenantRes.ok) {
        const json = await tenantRes.json();
        setTenants(json.data ?? json.tenants ?? []);
      }
    } catch {
      setError("Could not load billing configuration.");
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  }

  async function call(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((json as { error?: string }).error || "Request failed.");
    return json as Record<string, unknown>;
  }

  const savePricing = () =>
    run("pricing", async () => {
      const pricing: Record<string, number> = {};
      for (const item of SOLD_ITEMS) {
        const cents = dollarsToCents(prices[item] ?? "");
        if (cents === null) throw new Error(`${ITEM_LABELS[item]} price must be a dollar amount.`);
        pricing[item] = cents;
      }
      await call("/api/platform/billing", { method: "PUT", body: JSON.stringify({ pricing }) });
      setNotice("List prices saved. Sync the catalog to push them to Stripe.");
      await loadAll();
    });

  const syncCatalog = () =>
    run("sync", async () => {
      const json = await call("/api/platform/billing/sync", { method: "POST" });
      const entries = (json.entries ?? []) as { action: string }[];
      const created = entries.filter((e) => e.action === "created").length;
      setNotice(
        created === 0
          ? "Stripe already matches these prices — nothing to change."
          : `Synced. ${created} new Stripe ${created === 1 ? "price" : "prices"} created; existing subscribers keep the price they signed up on.`
      );
      await loadAll();
    });

  if (!loaded) {
    return (
      <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
        <p style={{ color: "var(--text-muted)" }}>Loading billing…</p>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      <div className="mb-6">
        <h1
          className="font-semibold tracking-tight mt-1"
          style={{
            fontFamily: "var(--font-display)",
            color: "var(--primary-900)",
            fontSize: "clamp(1.75rem, 5vw, 2.25rem)",
          }}
        >
          Billing
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
          Stripe credentials and what the plan costs.
        </p>
      </div>

      <BillingTabs />

      {error && (
        <div
          className="rounded-xl p-4 mb-6"
          style={{ background: "#fef2f2", border: "1px solid var(--danger)", color: "var(--danger)" }}
        >
          <span style={{ fontSize: "0.9375rem" }}>{error}</span>
        </div>
      )}
      {notice && (
        <div
          className="rounded-xl p-4 mb-6"
          style={{ background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text)" }}
        >
          <span style={{ fontSize: "0.9375rem" }}>{notice}</span>
        </div>
      )}

      <SaveErrorBanner error={saveError} />

      {/* ── Credentials ─────────────────────────────────────────────── */}
      <Card
        title="Stripe"
        description="The secret key authorises every charge; the webhook secret is what makes an inbound Stripe event trustworthy. Both are write-only — an existing value shows as dots and is left alone unless you replace it."
        dirty={isDirty(stripeKeys)}
        saving={savingSection === "stripe"}
        saved={savedSection === "stripe"}
        failed={failedSection === "stripe"}
        onSave={() => handleSave("stripe", stripeKeys)}
      >
        <div className="space-y-5">
          <Field
            label="Secret key"
            hint="From Stripe → Developers → API keys. A key starting sk_test_ runs against test mode." env={envOf("stripeSecretKey")}>
            <SecretInput
              value={val("stripeSecretKey")}
              onChange={(v) => setVal("stripeSecretKey", v)}
              placeholder="sk_live_…"
              visible={visibleSecrets.has("stripeSecretKey")}
              onToggle={() => toggleSecret("stripeSecretKey")}
            />
          </Field>
          <Field
            label="Webhook signing secret"
            hint="Add an endpoint at /api/webhooks/stripe for the customer.subscription.*, checkout.session.completed, subscription_schedule.* and invoice.* events, then paste its signing secret here. Without it, events are refused and paid plans never activate." env={envOf("stripeWebhookSecret")}>
            <SecretInput
              value={val("stripeWebhookSecret")}
              onChange={(v) => setVal("stripeWebhookSecret", v)}
              placeholder="whsec_…"
              visible={visibleSecrets.has("stripeWebhookSecret")}
              onToggle={() => toggleSecret("stripeWebhookSecret")}
            />
          </Field>
          {config && (
            <>
              <p style={{ fontSize: "0.875rem", color: "var(--text-light)" }}>
                {config.configured
                  ? `Connected to Stripe in ${config.testMode ? "TEST" : "LIVE"} mode.`
                  : "No secret key stored — districts see “payments aren’t set up yet”."}
              </p>
              {config.webhookCheck.health !== "unknown" && (
                <p style={{ fontSize: "0.875rem", color: WEBHOOK_HEALTH_COLOR[config.webhookCheck.health] }}>
                  Webhook: {config.webhookCheck.detail}
                </p>
              )}
            </>
          )}
        </div>
      </Card>

      {/* ── Prices ──────────────────────────────────────────────────── */}
      <div
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
      >
        <h2
          className="font-semibold tracking-widest uppercase mb-1"
          style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
        >
          Prices
        </h2>
        <p className="mb-5" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
          Set the annual price of the plan, which includes everything. The monthly price is
          derived — annual ÷ 12, rounded up to the dollar — so the two can never drift. Free is
          always $0 and is not listed. Districts still subscribed to the retired Core and add-on
          prices keep paying them until they change plan.
        </p>

        <div className="space-y-4">
          {SOLD_ITEMS.map((item) => {
            const cents = dollarsToCents(prices[item] ?? "");
            const entry = config?.catalog.find((c) => c.item === item && c.interval === "year");
            const synced =
              entry?.priceId != null && cents != null && entry.unitAmount === cents;
            return (
              <div key={item} className="flex flex-wrap items-end gap-4">
                <div style={{ width: "10rem" }}>
                  <Field label={`${ITEM_LABELS[item]} — per year`}>
                    <TextInput
                      value={prices[item] ?? ""}
                      onChange={(v) => setPrices((prev) => ({ ...prev, [item]: v }))}
                      placeholder="4000"
                    />
                  </Field>
                </div>
                <p className="pb-3" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
                  {cents === null
                    ? "Enter a dollar amount"
                    : `${formatUsd(monthlyCentsFromAnnual(cents))} / month`}
                  {" · "}
                  <span style={{ color: synced ? "var(--success)" : "var(--danger)" }}>
                    {synced ? "in Stripe" : "not in Stripe yet"}
                  </span>
                </p>
              </div>
            );
          })}
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={savePricing}
            disabled={busy !== null}
            className="px-4 py-2 rounded-lg font-medium"
            style={{ fontSize: "0.875rem", border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)" }}
          >
            {busy === "pricing" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
            {busy === "pricing" ? "Saving…" : "Save prices"}
          </button>
          <button
            type="button"
            onClick={syncCatalog}
            disabled={busy !== null || !config?.configured}
            className="px-4 py-2 rounded-lg font-medium"
            style={{ fontSize: "0.875rem", border: "1px solid var(--primary-500)", background: "var(--primary-500)", color: "#ffffff" }}
          >
            {busy === "sync" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
            {busy === "sync" ? "Syncing…" : "Sync prices to Stripe"}
          </button>
          <span style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
            Safe to run twice. Existing subscribers keep the price they signed up on.
          </span>
        </div>
      </div>

      {/* ── Pricing groups ──────────────────────────────────────────── */}
      {config && (
        <PricingGroups
          groups={config.groups ?? []}
          groupCatalog={config.groupCatalog ?? []}
          tenants={tenants}
          listPricing={config.pricing}
          disabled={busy !== null}
          onChanged={async (message) => {
            setNotice(message);
            setError(null);
            await loadAll();
          }}
          onError={setError}
        />
      )}

    </div>
  );
}
