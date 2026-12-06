"use client";

/**
 * Pricing groups on the platform billing Stripe tab — creating a co-op rate,
 * setting its price for the plan, and moving districts onto it.
 *
 * Split out of `page.tsx` rather than added to it: the page was already at the
 * length where the group editor needed a file of its own.
 */

import { useState } from "react";
import { Field, TextInput } from "../settings/_shared";
import {
  formatUsd,
  GROUP_PRICED_ITEM,
  monthlyCentsFromAnnual,
  type BillingItem,
} from "@/lib/billing/plans";

/** The one item a group may price. */
const GROUP_PRICED: readonly BillingItem[] = [GROUP_PRICED_ITEM];
import { Loader2 } from "lucide-react";

export interface PricingGroup {
  id: string;
  slug: string;
  name: string;
  annualCents: Record<string, number>;
  memberCount: number;
  /** Email domains that enrol a district into this group at signup. */
  domains: string[];
}

export interface GroupCatalogEntry {
  item: BillingItem;
  interval: "month" | "year";
  unitAmount: number;
  priceId: string | null;
  groupSlug: string | null;
}

export interface TenantRow {
  id: string;
  name: string;
  slug: string;
  pricingGroupId?: string | null;
}

/** Dollars in the form, cents on the wire — the API never sees a float. */
export function dollarsToCents(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  return Math.round(parseFloat(trimmed) * 100);
}

function centsToDollars(cents: number | undefined): string {
  if (cents == null) return "";
  return (cents / 100).toFixed(2).replace(/\.00$/, "");
}

const selectStyle = {
  border: "1px solid var(--border)",
  background: "var(--surface)",
  color: "var(--text)",
  fontSize: "1rem",
} as const;

interface AddDomainsReport {
  added: string[];
  alreadyHere: string[];
  taken: { domain: string; groupName: string }[];
  personal: string[];
  invalid: string[];
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** At most three examples, so a 200-address paste does not render a wall. */
function sample(items: string[]): string {
  if (items.length <= 3) return items.join(", ");
  return `${items.slice(0, 3).join(", ")} and ${items.length - 3} more`;
}

/**
 * The report as a sentence.
 *
 * A paste is normally part right, so every outcome gets said: silently dropping
 * the domain another county already holds is how an administrator ends up
 * believing a district is on a rate it is not on.
 */
function summarize(report: AddDomainsReport, groupName: string): string {
  const parts: string[] = [];

  parts.push(
    report.added.length > 0
      ? `Added ${plural(report.added.length, "domain", "domains")} to ${groupName}: ${sample(report.added)}.`
      : `Nothing new to add to ${groupName}.`
  );

  if (report.alreadyHere.length > 0) {
    parts.push(`${plural(report.alreadyHere.length, "domain was", "domains were")} already on it.`);
  }
  for (const { domain, groupName: owner } of report.taken.slice(0, 3)) {
    parts.push(`${domain} is claimed by ${owner}.`);
  }
  if (report.taken.length > 3) {
    parts.push(`${report.taken.length - 3} more are claimed by other groups.`);
  }
  if (report.personal.length > 0) {
    parts.push(
      `Skipped ${plural(report.personal.length, "personal email provider", "personal email providers")} (${sample(report.personal)}).`
    );
  }
  if (report.invalid.length > 0) {
    parts.push(`Could not read ${sample(report.invalid)}.`);
  }

  return parts.join(" ");
}

/** What an action just did, shown beside the controls that did it (the page banner can be scrolled away). */
interface Feedback {
  ok: boolean;
  text: string;
}

function InlineResult({ feedback, className }: { feedback: Feedback | null; className?: string }) {
  if (!feedback) return null;
  return (
    <p
      role={feedback.ok ? "status" : "alert"}
      className={className}
      style={{
        fontSize: "0.8125rem",
        color: feedback.ok ? "var(--success)" : "var(--danger)",
      }}
    >
      {feedback.text}
    </p>
  );
}

export function PricingGroups({
  groups,
  groupCatalog,
  tenants,
  listPricing,
  disabled,
  onChanged,
  onError,
}: {
  groups: PricingGroup[];
  groupCatalog: GroupCatalogEntry[];
  tenants: TenantRow[];
  /** Platform list price per item, in cents — what a blank field falls back to. */
  listPricing: Record<string, number | null>;
  disabled: boolean;
  onChanged: (message: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);

  async function call(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...init });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((json as { error?: string }).error || "Request failed.");
    return json as Record<string, unknown>;
  }

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    try {
      await action();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Something went wrong.";
      if (key === "create") setCreateError(message);
      onError(message);
    } finally {
      setBusy(null);
    }
  }

  const create = () =>
    run("create", async () => {
      setCreateError(null);
      await call("/api/platform/billing/groups", {
        method: "POST",
        body: JSON.stringify({ name: newName.trim(), slug: newSlug.trim() }),
      });
      setNewName("");
      setNewSlug("");
      setCreating(false);
      await onChanged("Pricing group created. Set its rates, then sync to Stripe.");
    });

  return (
    <div
      className="rounded-xl p-6 mb-6"
      style={{
        background: "var(--card)",
        border: "1px solid var(--border-light)",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      <h2
        className="font-semibold tracking-widest uppercase mb-1"
        style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
      >
        Pricing groups
      </h2>
      <p className="mb-5" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
        A negotiated plan price shared by a set of districts — a county co-op, a regional service
        agency. Each member still buys, pays and cancels on its own; the group only changes what
        they are charged. List the email domains its districts use and they are enrolled the
        moment they sign up. Leave the price blank to let members buy at the list price. A rate
        set for Core under the old add-on pricing does not carry over — set the plan price again.
        Rates reach Stripe on the next{" "}
        <strong>Sync prices to Stripe</strong>, and a district already subscribed keeps the price
        it signed up on until it changes plan.
      </p>

      {groups.length === 0 && !creating && (
        <p className="mb-4" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
          No groups yet — every district pays list price.
        </p>
      )}

      <div className="space-y-4">
        {groups.map((group) => (
          <GroupCard
            key={group.id}
            group={group}
            catalog={groupCatalog.filter((entry) => entry.groupSlug === group.slug)}
            tenants={tenants}
            listPricing={listPricing}
            disabled={disabled || busy !== null}
            call={call}
            onChanged={onChanged}
            onError={onError}
          />
        ))}
      </div>

      {creating ? (
        <div
          className="mt-4 rounded-lg p-4"
          style={{ border: "1px solid var(--border)", background: "var(--surface)" }}
        >
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Name" hint="Districts see this on their billing page.">
              <TextInput value={newName} onChange={setNewName} placeholder="Marion County ROE" />
            </Field>
            <Field
              label="Slug"
              hint="Permanent — it identifies this group's prices in Stripe and cannot be changed later."
            >
              <TextInput value={newSlug} onChange={setNewSlug} placeholder="marion-county" />
            </Field>
          </div>
          <div className="mt-4 flex gap-3">
            <button
              type="button"
              onClick={create}
              disabled={disabled || busy !== null || !newName.trim() || !newSlug.trim()}
              className="px-4 py-2 rounded-lg font-medium"
              style={{
                fontSize: "0.875rem",
                border: "1px solid var(--primary-500)",
                background: "var(--primary-500)",
                color: "#ffffff",
                opacity: !newName.trim() || !newSlug.trim() ? 0.6 : 1,
              }}
            >
              {busy === "create" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
              {busy === "create" ? "Creating…" : "Create group"}
            </button>
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="px-4 py-2 rounded-lg font-medium"
              style={{
                fontSize: "0.875rem",
                border: "1px solid var(--border)",
                background: "var(--card)",
                color: "var(--text)",
              }}
            >
              Cancel
            </button>
          </div>
          <InlineResult feedback={createError ? { ok: false, text: createError } : null} className="mt-3" />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setCreating(true)}
          disabled={disabled}
          className="mt-4 px-4 py-2 rounded-lg font-medium"
          style={{
            fontSize: "0.875rem",
            border: "1px solid var(--border)",
            background: "var(--surface)",
            color: "var(--text)",
          }}
        >
          New pricing group
        </button>
      )}
    </div>
  );
}

type Section = "actions" | "domains" | "members";

/** Which part of a group card a busy key belongs to (where its result is shown). */
function sectionOf(key: string): Section {
  if (key.startsWith("domain")) return "domains";
  if (key.startsWith("member:")) return "members";
  return "actions";
}

/* ── One group ──────────────────────────────────────────────────────────── */

function GroupCard({
  group,
  catalog,
  tenants,
  listPricing,
  disabled,
  call,
  onChanged,
  onError,
}: {
  group: PricingGroup;
  catalog: GroupCatalogEntry[];
  tenants: TenantRow[];
  listPricing: Record<string, number | null>;
  disabled: boolean;
  call: (path: string, init: RequestInit) => Promise<Record<string, unknown>>;
  onChanged: (message: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [rates, setRates] = useState<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    for (const item of GROUP_PRICED) next[item] = centsToDollars(group.annualCents[item]);
    return next;
  });
  const [addTenantId, setAddTenantId] = useState("");
  const [newDomain, setNewDomain] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // The last result, per part of the card, so it sits next to the control that
  // produced it instead of only in the page banner.
  const [feedback, setFeedback] = useState<{ section: Section; result: Feedback } | null>(null);
  const feedbackFor = (section: Section) => (feedback?.section === section ? feedback.result : null);

  const members = tenants.filter((t) => t.pricingGroupId === group.id);
  const nonMembers = tenants.filter((t) => t.pricingGroupId !== group.id);

  async function run(key: string, action: (changed: (message: string) => Promise<void>) => Promise<void>) {
    const section = sectionOf(key);
    // onChanged shows the message in the page banner; echo it here as well.
    const changed = async (message: string) => {
      setFeedback({ section, result: { ok: true, text: message } });
      await onChanged(message);
    };
    setBusy(key);
    setFeedback(null);
    try {
      await action(changed);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Something went wrong.";
      setFeedback({ section, result: { ok: false, text: message } });
      onError(message);
    } finally {
      setBusy(null);
    }
  }

  const saveRates = () =>
    run("rates", async (changed) => {
      const annualCents: Record<string, number> = {};
      for (const item of GROUP_PRICED) {
        const raw = (rates[item] ?? "").trim();
        // Blank means "this group has not negotiated a rate" — its members buy
        // at the list price. That is the omission, not a zero.
        if (raw === "") continue;
        const cents = dollarsToCents(raw);
        if (cents === null || cents <= 0) {
          throw new Error("The group price must be a dollar amount above zero, or blank.");
        }
        annualCents[item] = cents;
      }
      await call(`/api/platform/billing/groups/${group.id}`, {
        method: "PATCH",
        body: JSON.stringify({ annualCents }),
      });
      await changed(`${group.name} rates saved. Sync to Stripe to make them live.`);
    });

  const setMembership = (tenantId: string, groupId: string | null, message: string) =>
    run(`member:${tenantId}`, async (changed) => {
      await call(`/api/platform/billing/tenants/${tenantId}`, {
        method: "PATCH",
        body: JSON.stringify({ pricingGroupId: groupId }),
      });
      setAddTenantId("");
      await changed(message);
    });

  const addDomains = () =>
    run("domain", async (changed) => {
      const json = await call(`/api/platform/billing/groups/${group.id}/domains`, {
        method: "POST",
        body: JSON.stringify({ domains: newDomain }),
      });
      // Only clear the box on a paste that fully landed. Leaving the text in
      // place is what lets an administrator see which entries the report is
      // complaining about and fix them, rather than retyping the list.
      const report = json.report as AddDomainsReport;
      if (report.taken.length === 0 && report.personal.length === 0 && report.invalid.length === 0) {
        setNewDomain("");
      }
      await changed(summarize(report, group.name));
    });

  const removeDomain = (domain: string) =>
    run(`domain:${domain}`, async (changed) => {
      await call(`/api/platform/billing/groups/${group.id}/domains`, {
        method: "DELETE",
        body: JSON.stringify({ domain }),
      });
      await changed(
        `${domain} removed. Districts already on the ${group.name} rate stay on it.`
      );
    });

  const remove = () =>
    run("delete", async (changed) => {
      await call(`/api/platform/billing/groups/${group.id}`, { method: "DELETE" });
      await changed(
        `${group.name} dissolved. Its districts pay list price for anything they buy from now on.`
      );
    });

  return (
    <div
      className="rounded-lg p-4"
      style={{ border: "1px solid var(--border)", background: "var(--surface)" }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
        <div>
          <span style={{ fontSize: "1rem", fontWeight: 600, color: "var(--text)" }}>
            {group.name}
          </span>
          <span
            className="ml-2"
            style={{ fontFamily: "monospace", fontSize: "0.8125rem", color: "var(--text-light)" }}
          >
            {group.slug}
          </span>
        </div>
        <span style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
          {members.length === 1 ? "1 district" : `${members.length} districts`}
        </span>
      </div>

      <div className="space-y-3">
        {GROUP_PRICED.map((item) => {
          const typed = (rates[item] ?? "").trim();
          const cents = typed === "" ? null : dollarsToCents(typed);
          const entry = catalog.find((c) => c.item === item && c.interval === "year");
          const list = listPricing[item];
          return (
            <div key={item} className="flex flex-wrap items-end gap-4">
              <div style={{ width: "10rem" }}>
                <Field label="Plan — per year">
                  <TextInput
                    value={rates[item] ?? ""}
                    onChange={(v) => setRates((prev) => ({ ...prev, [item]: v }))}
                    placeholder={list != null ? centsToDollars(list) : ""}
                  />
                </Field>
              </div>
              <p className="pb-3" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
                {typed === ""
                  ? "list price"
                  : cents === null
                    ? "Enter a dollar amount"
                    : `${formatUsd(monthlyCentsFromAnnual(cents))} / month`}
                {typed !== "" && cents !== null && (
                  <>
                    {" · "}
                    <span
                      style={{
                        color:
                          entry?.priceId != null && entry.unitAmount === cents
                            ? "var(--success)"
                            : "var(--danger)",
                      }}
                    >
                      {entry?.priceId != null && entry.unitAmount === cents
                        ? "in Stripe"
                        : "not in Stripe yet"}
                    </span>
                  </>
                )}
              </p>
            </div>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={saveRates}
          disabled={disabled || busy !== null}
          className="px-3 py-1.5 rounded-lg font-medium"
          style={{
            fontSize: "0.875rem",
            border: "1px solid var(--border)",
            background: "var(--card)",
            color: "var(--text)",
          }}
        >
          {busy === "rates" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
          {busy === "rates" ? "Saving…" : "Save rates"}
        </button>
        {confirmingDelete ? (
          <>
            <button
              type="button"
              onClick={remove}
              disabled={disabled || busy !== null}
              className="px-3 py-1.5 rounded-lg font-medium"
              style={{
                fontSize: "0.875rem",
                border: "1px solid var(--danger)",
                background: "var(--danger)",
                color: "#ffffff",
              }}
            >
              {busy === "delete" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
              {busy === "delete" ? "Dissolving…" : "Yes, dissolve"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmingDelete(false)}
              className="px-3 py-1.5 rounded-lg font-medium"
              style={{
                fontSize: "0.8125rem",
                border: "1px solid var(--border)",
                background: "var(--card)",
                color: "var(--text)",
              }}
            >
              Keep it
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            disabled={disabled || busy !== null}
            className="px-3 py-1.5 rounded-lg font-medium"
            style={{
              fontSize: "0.8125rem",
              border: "1px solid var(--danger)",
              background: "var(--card)",
              color: "var(--danger)",
            }}
          >
            Dissolve
          </button>
        )}
        <InlineResult feedback={feedbackFor("actions")} />
      </div>

      {/* ── Sign-up domains ──────────────────────────────────────────── */}
      <div className="mt-5 pt-4" style={{ borderTop: "1px solid var(--border-light)" }}>
        <p className="mb-3" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
          A district signing up from one of these email domains is put on this rate
          automatically. Paste the county&rsquo;s whole roster if you have one — addresses,
          web addresses or bare domains, separated however they come. Duplicates collapse, so
          forty staff addresses at one district count once. This applies to{" "}
          <strong>new signups</strong>; districts that already exist are added below.
        </p>
        {group.domains.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-3">
            {group.domains.map((domain) => (
              <span
                key={domain}
                className="inline-flex items-center gap-2 rounded-full px-3 py-1"
                style={{
                  fontSize: "0.8125rem",
                  fontFamily: "monospace",
                  border: "1px solid var(--border)",
                  background: "var(--card)",
                  color: "var(--text)",
                }}
              >
                {domain}
                <button
                  type="button"
                  onClick={() => removeDomain(domain)}
                  disabled={disabled || busy !== null}
                  aria-label={`Stop enrolling ${domain} into ${group.name}`}
                  aria-busy={busy === `domain:${domain}` || undefined}
                  className="disabled:opacity-50"
                  style={{ color: "var(--text-light)", lineHeight: 1 }}
                >
                  {busy === `domain:${domain}` ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : "×"}
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          value={newDomain}
          onChange={(e) => setNewDomain(e.target.value)}
          rows={3}
          spellCheck={false}
          aria-label={`Email addresses or domains to add to ${group.name}`}
          placeholder={"jane@d901.org, bob@oakridge-hs.org\nd901.org"}
          className="w-full rounded-lg px-4 py-3 transition-colors"
          style={{
            border: "1px solid var(--border)",
            background: "var(--surface)",
            color: "var(--text)",
            fontSize: "0.9375rem",
            fontFamily: "monospace",
            resize: "vertical",
          }}
        />
        <button
          type="button"
          onClick={addDomains}
          disabled={disabled || busy !== null || !newDomain.trim()}
          className="mt-3 px-3 py-1.5 rounded-lg font-medium"
          style={{
            fontSize: "0.875rem",
            border: "1px solid var(--border)",
            background: "var(--card)",
            color: "var(--text)",
            opacity: newDomain.trim() ? 1 : 0.6,
          }}
        >
          {busy === "domain" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
          {busy === "domain" ? "Adding…" : "Add domains"}
        </button>
        <InlineResult feedback={feedbackFor("domains")} className="mt-2" />
      </div>

      {/* ── Members ──────────────────────────────────────────────────── */}
      <div className="mt-5 pt-4" style={{ borderTop: "1px solid var(--border-light)" }}>
        {members.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-3">
            {members.map((member) => (
              <span
                key={member.id}
                className="inline-flex items-center gap-2 rounded-full px-3 py-1"
                style={{
                  fontSize: "0.8125rem",
                  border: "1px solid var(--border)",
                  background: "var(--card)",
                  color: "var(--text)",
                }}
              >
                {member.name}
                <button
                  type="button"
                  onClick={() =>
                    setMembership(
                      member.id,
                      null,
                      `${member.name} moved back to list pricing.`
                    )
                  }
                  disabled={disabled || busy !== null}
                  aria-label={`Remove ${member.name} from ${group.name}`}
                  aria-busy={busy === `member:${member.id}` || undefined}
                  className="disabled:opacity-50"
                  style={{ color: "var(--text-light)", lineHeight: 1 }}
                >
                  {busy === `member:${member.id}` ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : "×"}
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={addTenantId}
            onChange={(e) => setAddTenantId(e.target.value)}
            disabled={disabled || busy !== null}
            className="rounded-lg px-3 py-2"
            style={{ ...selectStyle, fontSize: "0.875rem" }}
          >
            <option value="">Add a district…</option>
            {nonMembers.map((tenant) => (
              <option key={tenant.id} value={tenant.id}>
                {tenant.name}
                {tenant.pricingGroupId ? " (in another group)" : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() =>
              setMembership(
                addTenantId,
                group.id,
                `District added to ${group.name}. They are quoted its rates from now on; an existing subscription keeps its current price until they change plan.`
              )
            }
            disabled={disabled || busy !== null || !addTenantId}
            className="px-3 py-1.5 rounded-lg font-medium"
            style={{
              fontSize: "0.8125rem",
              border: "1px solid var(--border)",
              background: "var(--card)",
              color: "var(--text)",
              opacity: addTenantId ? 1 : 0.6,
            }}
          >
            {addTenantId !== "" && busy === `member:${addTenantId}` && (
              <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />
            )}
            Add
          </button>
        </div>
        <InlineResult feedback={feedbackFor("members")} className="mt-2" />
      </div>
    </div>
  );
}
