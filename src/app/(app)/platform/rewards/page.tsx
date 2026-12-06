"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Card,
  Field,
  SecretInput,
  TextInput,
  usePlatformSettings,
  useVisibleSecrets,
} from "../settings/_shared";
import { Loader2 } from "lucide-react";

/**
 * Help-video gift cards: the rules, the Tremendous account, and the approval
 * queue. Nothing is paid until Send is clicked here (src/lib/help/rewards.ts).
 */

const ruleKeys = [
  "helpVideoRewardEnabled",
  "helpVideoRewardAmountCents",
  "helpVideoRewardThreshold",
  "helpVideoRewardMaxPerDistrict",
  "helpVideoRewardAnnualCapCents",
];
const tremendousKeys = ["tremendousApiKey", "tremendousFundingSourceId", "tremendousCampaignId"];

interface RewardRow {
  id: string;
  district: string;
  districtSlug: string;
  name: string;
  email: string;
  amountCents: number;
  videosCounted: number;
  status: string;
  tremendousOrderId: string | null;
  error: string | null;
  decidedByEmail: string | null;
  decidedAt: string | null;
  createdAt: string;
}

const STATUS_LABEL: Record<string, string> = {
  ELIGIBLE: "Awaiting approval",
  HELD_CAP: "Over yearly limit",
  FAILED: "Failed",
  SENT: "Sent",
  DECLINED: "Declined",
};

const dollars = (cents: number) => `$${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;

/** The form stores cents; people think in dollars. */
function DollarInput({ cents, onChange, placeholder }: { cents: string; onChange: (v: string) => void; placeholder: string }) {
  const shown = cents === "" ? "" : String(Number(cents) / 100);
  return (
    <TextInput
      value={shown}
      onChange={(v) => {
        const t = v.trim();
        if (t === "") return onChange("");
        const n = Number(t);
        if (Number.isFinite(n) && n >= 0) onChange(String(Math.round(n * 100)));
      }}
      placeholder={placeholder}
    />
  );
}

export default function PlatformRewardsPage() {
  const { val, setVal, envOf, isDirty, handleSave, savingSection, failedSection, savedSection, loaded, saveError } = usePlatformSettings();
  const { visible, toggle } = useVisibleSecrets();
  const [rows, setRows] = useState<RewardRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/platform/rewards");
    const json = await res.json().catch(() => ({}));
    setRows(res.ok ? json.data : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (row: RewardRow, action: "send" | "decline") => {
    const verb = action === "send" ? `Send a ${dollars(row.amountCents)} gift card to ${row.name} <${row.email}>?` : `Decline ${row.name}'s card? It cannot be sent afterwards.`;
    if (!window.confirm(verb)) return;
    // Keyed by action too, so only the button that was clicked spins.
    setBusy(`${row.id}:${action}`);
    setRowError(null);
    try {
      const res = await fetch(`/api/platform/rewards/${row.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setRowError(json.error || `Failed (${res.status})`);
      }
      await load();
    } catch (err) {
      console.error("[/api/platform/rewards] action failed:", err);
      setRowError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  };

  if (!loaded) {
    return (
      <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
        <p style={{ color: "var(--text-muted)" }}>Loading…</p>
      </div>
    );
  }

  const pending = rows?.filter((r) => ["ELIGIBLE", "HELD_CAP", "FAILED"].includes(r.status)) ?? [];
  const done = rows?.filter((r) => !pending.includes(r)) ?? [];

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      <div className="mb-6">
        <h1
          className="font-semibold tracking-tight mt-1"
          style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
        >
          Help video gift cards
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
          District superusers that their district has signed up earn a card each time they finish another set of help videos they
          had not watched before. Cards wait here until you send them.
        </p>
      </div>

      {saveError && (
        <p className="mb-4 rounded-lg px-4 py-3" style={{ background: "var(--danger-bg)", color: "var(--danger)" }}>
          {saveError}
        </p>
      )}

      <Card
        title="Rules"
        description="Recipients are public employees and this platform is a vendor to their district. Gift-ban rules are usually cumulative per person per year (Illinois exempts under $100 per source per year), so both caps stop at $99."
        dirty={isDirty(ruleKeys)}
        saving={savingSection === "rules"}
        saved={savedSection === "rules"}
        failed={failedSection === "rules"}
        onSave={() => handleSave("rules", ruleKeys)}
      >
        <Field label="Program" hint="Off hides every progress bar, stops new cards being earned, and blocks Send." env={envOf("helpVideoRewardEnabled")}>
          <select
            value={val("helpVideoRewardEnabled") === "true" ? "true" : "false"}
            onChange={(e) => setVal("helpVideoRewardEnabled", e.target.value)}
            className="w-full rounded-lg px-4 py-3"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
          >
            <option value="false">Off</option>
            <option value="true">On</option>
          </select>
        </Field>
        <Field label="Card amount (dollars)" hint="Per card. $1–$99. Blank is $25." env={envOf("helpVideoRewardAmountCents")}>
          <DollarInput cents={val("helpVideoRewardAmountCents")} onChange={(v) => setVal("helpVideoRewardAmountCents", v)} placeholder="25" />
        </Field>
        <Field label="Videos per card" hint="Each video counts once per person, so the number of guide videos limits how many cards anyone can earn. Changing this affects only videos not already spent on a card. Blank is 15." env={envOf("helpVideoRewardThreshold")}>
          <TextInput value={val("helpVideoRewardThreshold")} onChange={(v) => setVal("helpVideoRewardThreshold", v)} placeholder="15" />
        </Field>
        <Field label="People per district" hint="How many superusers each district may sign up. Anyone who earned a card this year keeps their place until January 1. Blank is 2." env={envOf("helpVideoRewardMaxPerDistrict")}>
          <TextInput value={val("helpVideoRewardMaxPerDistrict")} onChange={(v) => setVal("helpVideoRewardMaxPerDistrict", v)} placeholder="2" />
        </Field>
        <Field label="Yearly limit per person (dollars)" hint="Total of all cards to one email address in a calendar year, across districts. A card that would cross it is held. $1–$99. Blank is $99." env={envOf("helpVideoRewardAnnualCapCents")}>
          <DollarInput cents={val("helpVideoRewardAnnualCapCents")} onChange={(v) => setVal("helpVideoRewardAnnualCapCents", v)} placeholder="99" />
        </Field>
      </Card>

      <Card
        title="Tremendous"
        description="The account cards are ordered from. A key beginning TEST_ uses the Tremendous sandbox, so no real money moves."
        dirty={isDirty(tremendousKeys)}
        saving={savingSection === "tremendous"}
        saved={savedSection === "tremendous"}
        failed={failedSection === "tremendous"}
        onSave={() => handleSave("tremendous", tremendousKeys)}
      >
        <Field label="API key" env={envOf("tremendousApiKey")}>
          <SecretInput value={val("tremendousApiKey")} onChange={(v) => setVal("tremendousApiKey", v)} placeholder="TEST_… or PROD_…" visible={visible.has("tremendousApiKey")} onToggle={() => toggle("tremendousApiKey")} />
        </Field>
        <Field label="Funding source ID" hint="Where the money comes from — e.g. your account balance's funding source." env={envOf("tremendousFundingSourceId")}>
          <TextInput value={val("tremendousFundingSourceId")} onChange={(v) => setVal("tremendousFundingSourceId", v)} placeholder="Funding source ID" />
        </Field>
        <Field label="Campaign ID" hint="Decides which gift cards the recipient may choose from, and the email they get." env={envOf("tremendousCampaignId")}>
          <TextInput value={val("tremendousCampaignId")} onChange={(v) => setVal("tremendousCampaignId", v)} placeholder="Campaign ID" />
        </Field>
      </Card>

      <section className="rounded-xl p-6 mb-6" style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
        <h2 className="font-semibold tracking-widest uppercase mb-4" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
          Waiting for you ({pending.length})
        </h2>
        {rowError && <p className="mb-3" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>{rowError}</p>}
        {rows === null ? (
          <p style={{ color: "var(--text-muted)" }}>Loading…</p>
        ) : pending.length === 0 ? (
          <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>Nothing to approve.</p>
        ) : (
          <RewardTable rows={pending} busy={busy} onAct={act} />
        )}
      </section>

      {done.length > 0 && (
        <section className="rounded-xl p-6 mb-6" style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
          <h2 className="font-semibold tracking-widest uppercase mb-4" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
            History
          </h2>
          <RewardTable rows={done} busy={busy} />
        </section>
      )}
    </div>
  );
}

function RewardTable({
  rows,
  busy,
  onAct,
}: {
  rows: RewardRow[];
  busy: string | null;
  onAct?: (row: RewardRow, action: "send" | "decline") => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full" style={{ fontSize: "0.875rem" }}>
        <thead>
          <tr style={{ color: "var(--text-light)", textAlign: "left" }}>
            <th className="py-2 pr-4 font-medium">Person</th>
            <th className="py-2 pr-4 font-medium">District</th>
            <th className="py-2 pr-4 font-medium">Amount</th>
            <th className="py-2 pr-4 font-medium">Earned</th>
            <th className="py-2 pr-4 font-medium">Status</th>
            {onAct && <th className="py-2 font-medium" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} style={{ borderTop: "1px solid var(--border-light)", color: "var(--text)" }}>
              <td className="py-3 pr-4">
                <div>{r.name}</div>
                <div style={{ color: "var(--text-muted)" }}>{r.email}</div>
              </td>
              <td className="py-3 pr-4">{r.district}</td>
              <td className="py-3 pr-4">{dollars(r.amountCents)}</td>
              <td className="py-3 pr-4">
                {new Date(r.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                <div style={{ color: "var(--text-muted)" }}>{r.videosCounted} videos</div>
              </td>
              <td className="py-3 pr-4">
                <div>{STATUS_LABEL[r.status] ?? r.status}</div>
                {r.error && <div style={{ color: "var(--danger)" }}>{r.error}</div>}
                {r.tremendousOrderId && <div style={{ color: "var(--text-muted)" }}>Order {r.tremendousOrderId}</div>}
                {r.decidedByEmail && <div style={{ color: "var(--text-muted)" }}>by {r.decidedByEmail}</div>}
              </td>
              {onAct && (
                <td className="py-3 whitespace-nowrap text-right">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => onAct(r, "send")}
                    className="rounded-lg px-3 py-1.5 font-semibold mr-2 disabled:opacity-50"
                    style={{ background: "var(--primary-900)", color: "#fff" }}
                  >
                    {busy === `${r.id}:send` && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                    {busy === `${r.id}:send` ? "Working…" : r.status === "FAILED" ? "Retry" : "Send"}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => onAct(r, "decline")}
                    className="rounded-lg px-3 py-1.5 disabled:opacity-50"
                    style={{ border: "1px solid var(--border)", color: "var(--text-muted)" }}
                  >
                    {busy === `${r.id}:decline` && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                    {busy === `${r.id}:decline` ? "Declining…" : "Decline"}
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
