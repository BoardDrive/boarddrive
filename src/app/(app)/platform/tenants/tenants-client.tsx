"use client";

import UpdateAvailableNotice from "@/components/update-available-notice";
import { useState, useEffect, useRef, useCallback } from "react";
import type { Plan } from "@/lib/tenant";
import type { Role } from "@/lib/types";
import { assignablePlanLabels, legacyPlanLabels, planColors, unknownBadge, badgeOptions } from "@/lib/config";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAsyncAction } from "@/lib/use-async-action";

type TenantStatus = "ACTIVE" | "SUSPENDED" | "TRIAL";

interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  plan: Plan;
  createdAt: string;
  updatedAt: string;
  /** Set by the fleet migrator when this district's schema migration failed. */
  lastMigrationError?: string | null;
  lastMigratedAt?: string | null;
  /** Journal hash of the last successful migration; compared to currentSchemaHash. */
  schemaHash?: string | null;
}

interface ServiceAccountInfo {
  clientEmail: string;
  addedAt: string;
  verifiedAt: string | null;
  shareGroupEmail: string | null;
  shareGroupId: string | null;
  /** True once this district authenticates by workload identity federation. */
  federated: boolean;
}

function shareAddressFor(info: ServiceAccountInfo | null): string | null {
  if (!info) return null;
  return info.shareGroupEmail ?? info.clientEmail;
}

interface Member {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  role: Role;
  createdAt: string;
}


/** An active district whose last successful migration predates this deployment's journal. */
function schemaBehind(t: Tenant, currentSchemaHash: string | null): boolean {
  return t.status === "ACTIVE" && currentSchemaHash !== null && t.schemaHash !== currentSchemaHash;
}

const statusLabels: Record<TenantStatus, string> = {
  ACTIVE: "Active",
  SUSPENDED: "Suspended",
  TRIAL: "Trial",
};

const statusColors: Record<TenantStatus, { bg: string; text: string }> = {
  ACTIVE: { bg: "#ecfdf5", text: "#059669" },
  SUSPENDED: { bg: "var(--danger-bg, #fef2f2)", text: "var(--danger, #dc2626)" },
  TRIAL: { bg: "var(--warning-bg)", text: "var(--warning)" },
};

const roleLabels: Record<Role, string> = {
  PLATFORM_ADMIN: "Platform Admin",
  SUPERUSER: "Superuser",
  ADMIN: "Admin",
  BOARD_PRESIDENT: "Board President",
  BOARD_MEMBER: "Board Member",
  STAFF: "Staff",
  READER: "Reader",
  PUBLIC: "Public",
};

const roleColors: Record<Role, { bg: string; text: string }> = {
  PLATFORM_ADMIN: { bg: "var(--danger-bg, #fef2f2)", text: "var(--danger)" },
  SUPERUSER: { bg: "var(--danger-bg, #fef2f2)", text: "var(--danger)" },
  ADMIN: { bg: "var(--primary-100)", text: "var(--primary-900)" },
  BOARD_PRESIDENT: { bg: "#dbeafe", text: "#0c4a6e" },
  STAFF: { bg: "var(--accent-100)", text: "var(--accent-700)" },
  BOARD_MEMBER: { bg: "var(--warning-bg)", text: "var(--warning)" },
  READER: { bg: "var(--surface-warm)", text: "var(--text-muted)" },
  PUBLIC: { bg: "var(--surface-warm)", text: "var(--text-muted)" },
};

// ── Hosted file storage for a single tenant ────────────────────────
type StorageStatus =
  | { hasStorage: true }
  | { hasStorage: false; canProvision: boolean; reason: string | null; needsKey?: boolean };

function HostedStoragePanel({ tenantId }: { tenantId: string }) {
  const [label, setLabel] = useState("Loading hosted storage…");
  const [level, setLevel] = useState<"ok" | "warn" | "watch" | null>(null);
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [reload, setReload] = useState(0);
  const [neonKey, setNeonKey] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/admin/tenants/${tenantId}/storage`)
      .then((r) => r.json())
      .then((json) => {
        if (!cancelled) setStatus((json?.data as StorageStatus | undefined) ?? null);
      })
      .catch(() => {});
    fetch(`/api/admin/tenants/${tenantId}/storage-usage`)
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return;
        const total = Number(json?.data?.totalBytes ?? 0);
        const nextLevel = json?.data?.level === "watch" || json?.data?.level === "warn" ? json.data.level : "ok";
        const gb = total / (1024 * 1024 * 1024);
        const mb = total / (1024 * 1024);
        const pretty =
          gb >= 1 ? `${gb.toFixed(2)} GB` : mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(total / 1024)} KB`;
        const suffix =
          nextLevel === "watch"
            ? " — over 20 GB watch line"
            : nextLevel === "warn"
              ? " — over 5 GB warning"
              : "";
        setLevel(nextLevel);
        setLabel(`Hosted file storage: ${pretty} (${total.toLocaleString()} bytes)${suffix}`);
      })
      .catch(() => {
        if (cancelled) return;
        setLevel(null);
        setLabel("Hosted file storage: unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [tenantId, reload]);

  const setup = useAsyncAction(async () => {
    const key = neonKey.trim();
    const res = await fetch(`/api/admin/tenants/${tenantId}/storage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(key ? { neonApiKey: key } : {}),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      throw new Error(json?.error ?? "Could not set up file storage");
    }
    setNeonKey("");
    setReload((n) => n + 1);
  });

  const noStorage = status && !status.hasStorage ? status : null;

  return (
    <div
      className="px-5 py-3"
      style={{
        borderTop: "1px solid var(--border-light)",
        color: level === "watch" || level === "warn" ? "var(--warning, #b45309)" : "var(--text-muted)",
        fontSize: "0.875rem",
      }}
    >
      {noStorage ? (
        <div className="flex flex-col gap-2">
          <span>
            Hosted file storage: not set up. Uploads go to Google Drive if it is connected, and the Policy
            Library is unavailable.
          </span>
          {noStorage.canProvision ? (
            <div>
              <Button size="sm" loading={setup.pending} onClick={() => void setup.run()}>
                Set up file storage
              </Button>
            </div>
          ) : noStorage.needsKey ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (neonKey.trim()) void setup.run();
              }}
            >
              <label htmlFor={`neon-key-${tenantId}`}>
                Paste a Neon API key. In Neon: <strong>Account settings → API keys → Create</strong>{" "}
                (from Vercel: Storage → your database → Open in Neon). BoardDrive finds the project itself.
              </label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id={`neon-key-${tenantId}`}
                  type="password"
                  autoComplete="off"
                  placeholder="napi_…"
                  value={neonKey}
                  onChange={(e) => setNeonKey(e.target.value)}
                  className="max-w-sm"
                />
                <Button size="sm" type="submit" loading={setup.pending} disabled={!neonKey.trim()}>
                  Set up file storage
                </Button>
              </div>
            </form>
          ) : (
            noStorage.reason && <span>{noStorage.reason}</span>
          )}
          {setup.error && (
            <span role="alert" style={{ color: "var(--danger)" }}>
              {setup.error}
            </span>
          )}
        </div>
      ) : (
        label
      )}
    </div>
  );
}

interface BetaFeatureRow {
  key: string;
  label: string;
  granted: boolean;
  districtOn: boolean | null;
  planAllows: boolean;
  enabled: boolean | null;
}

/**
 * The platform's half of each beta: granted, the district may switch it on in
 * its own settings; not granted, it is off and hidden there. The status line
 * says which half is holding a granted beta back.
 */
function BetaFeaturesPanel({ tenantId }: { tenantId: string }) {
  const [rows, setRows] = useState<BetaFeatureRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/admin/tenants/${tenantId}/beta-features`)
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json?.error || "Could not load beta features.");
        setRows(json.features);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load beta features."));
  }, [tenantId]);

  async function setGranted(key: string, granted: boolean) {
    setSavingKey(key);
    setError(null);
    try {
      const r = await fetch(`/api/admin/tenants/${tenantId}/beta-features`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feature: key, granted }),
      });
      const json = await r.json();
      if (!r.ok) throw new Error(json?.error || "Could not save.");
      setRows(json.features);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setSavingKey(null);
    }
  }

  function status(row: BetaFeatureRow): string {
    if (!row.granted) return "Off — not granted";
    if (!row.planAllows) return "Granted — plan is below this feature's floor";
    if (row.enabled === true) return "On";
    if (row.districtOn === false) return "Granted — the district has not switched it on";
    if (row.enabled === false) return "Granted — AI is off for this district";
    return "Granted — district settings unavailable";
  }

  return (
    <div className="px-5 py-4" style={{ borderTop: "1px solid var(--border-light)" }}>
      <div className="font-medium mb-1" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
        Beta features
      </div>
      <p className="mb-3" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
        A granted beta appears in the district&apos;s settings for a superuser to switch on. Revoking it turns it off for the district at once, whatever they chose.
      </p>
      {error && (
        <p className="mb-2" style={{ color: "var(--danger)", fontSize: "0.8125rem" }}>{error}</p>
      )}
      {!rows ? (
        !error && <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>Loading…</p>
      ) : rows.length === 0 ? (
        <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>No features are in beta.</p>
      ) : (
        <div className="space-y-2">
          {rows.map((row) => (
            <label key={row.key} className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={row.granted}
                disabled={savingKey === row.key}
                onChange={(e) => setGranted(row.key, e.target.checked)}
                style={{ accentColor: "var(--primary-600)", marginTop: "0.25rem" }}
              />
              <span className="min-w-0">
                <span style={{ color: "var(--text)", fontSize: "0.875rem" }}>{row.label}</span>
                <span className="block" style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
                  {savingKey === row.key && <Loader2 className="size-3.5 animate-spin inline-block mr-1.5 align-[-2px]" aria-hidden />}
                  {savingKey === row.key ? "Saving…" : status(row)}
                </span>
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function MembersPanel({ tenantId }: { tenantId: string }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [addEmail, setAddEmail] = useState("");
  const [addPassword, setAddPassword] = useState("");
  const [addRole, setAddRole] = useState<Role>("STAFF");
  const [addLoading, setAddLoading] = useState(false);
  const [addError, setAddError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/admin/tenants/${tenantId}/members`)
      .then((r) => r.json())
      .then((data) => {
        setMembers(data.data || []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [tenantId]);

  async function addMember(e: React.FormEvent) {
    e.preventDefault();
    setAddError("");
    setAddLoading(true);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: addEmail.trim(), role: addRole, ...(addPassword ? { password: addPassword } : {}) }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAddError(data.error || "Failed to add member.");
        return;
      }
      setMembers((prev) => [...prev, data.data]);
      setAddEmail("");
      setAddPassword("");
      setAddRole("STAFF");
    } catch {
      setAddError("Network error.");
    } finally {
      setAddLoading(false);
    }
  }

  async function updateMemberRole(memberId: string, newRole: Role) {
    const res = await fetch(`/api/admin/tenants/${tenantId}/members/${memberId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: newRole }),
    });
    if (res.ok) {
      setMembers((prev) => prev.map((m) => (m.id === memberId ? { ...m, role: newRole } : m)));
    }
  }

  async function removeMember(memberId: string) {
    const res = await fetch(`/api/admin/tenants/${tenantId}/members/${memberId}`, { method: "DELETE" });
    if (res.ok) {
      setMembers((prev) => prev.filter((m) => m.id !== memberId));
    }
    setConfirmDeleteId(null);
  }

  return (
    <div
      className="px-5 py-4"
      style={{ background: "var(--surface-warm, #fafaf9)", borderTop: "1px solid var(--border-light)" }}
    >
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-medium" style={{ fontSize: "0.9375rem", color: "var(--text)" }}>
          Members
        </h3>
      </div>

      {/* Add member form */}
      <form onSubmit={addMember} className="flex items-end gap-2 mb-3 flex-wrap">
        <div className="flex flex-col gap-1 flex-1 min-w-[200px]">
          <label style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>Email</label>
          <input
            type="email"
            value={addEmail}
            onChange={(e) => setAddEmail(e.target.value)}
            required
            placeholder="user@school.edu"
            className="px-2.5 py-1.5 rounded-lg"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem" }}
          />
        </div>
        <div className="flex flex-col gap-1 min-w-[140px]">
          <label style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>Password <span style={{ color: "var(--text-light)" }}>(optional)</span></label>
          <input
            type="password"
            value={addPassword}
            onChange={(e) => setAddPassword(e.target.value)}
            placeholder="Min. 8 chars"
            minLength={8}
            className="px-2.5 py-1.5 rounded-lg"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem" }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>Role</label>
          <select
            value={addRole}
            onChange={(e) => setAddRole(e.target.value as Role)}
            className="px-2.5 py-1.5 rounded-lg"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem" }}
          >
            {(Object.keys(roleLabels) as Role[]).map((r) => (
              <option key={r} value={r}>{roleLabels[r]}</option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          disabled={addLoading}
          className="px-3 py-1.5 rounded-lg font-medium"
          style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: addLoading ? 0.6 : 1 }}
        >
          {addLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
          {addLoading ? "..." : "Add"}
        </button>
      </form>
      {addError && <p className="mb-2" style={{ color: "var(--danger)", fontSize: "0.8125rem" }}>{addError}</p>}

      {/* Member list */}
      {loading ? (
        <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>Loading...</p>
      ) : members.length === 0 ? (
        <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>No members yet.</p>
      ) : (
        <div className="space-y-1.5">
          {members.map((m) => {
            const rc = roleColors[m.role] ?? unknownBadge;
            return (
              <div
                key={m.id}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg"
                style={{ background: "var(--card)", border: "1px solid var(--border-light)" }}
              >
                <div className="min-w-0 flex-1">
                  <span className="font-medium" style={{ color: "var(--text)", fontSize: "0.875rem" }}>
                    {m.name || m.email}
                  </span>
                  {m.name && (
                    <span className="ml-2" style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
                      {m.email}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={m.role}
                    onChange={(e) => updateMemberRole(m.id, e.target.value as Role)}
                    className="px-2 py-1 rounded-lg font-medium cursor-pointer"
                    style={{ background: rc.bg, color: rc.text, border: "1px solid var(--border-light)", fontSize: "0.8125rem" }}
                  >
                    {badgeOptions(roleLabels, m.role).map((r) => (
                      <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                  </select>
                  {confirmDeleteId === m.id ? (
                    <span className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() => removeMember(m.id)}
                        className="px-2 py-0.5 rounded font-medium"
                        style={{ background: "var(--danger, #dc2626)", color: "white", fontSize: "0.8125rem" }}
                      >
                        Yes
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-0.5 rounded font-medium"
                        style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.8125rem" }}
                      >
                        No
                      </button>
                    </span>
                  ) : (
                    <button
                      onClick={() => setConfirmDeleteId(m.id)}
                      className="px-2 py-0.5 rounded font-medium transition-colors hover:opacity-80"
                      style={{ background: "var(--danger-bg, #fef2f2)", color: "var(--danger, #dc2626)", fontSize: "0.8125rem" }}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Drive service account panel for a single tenant ────────────────
//
// The platform service account is a member of EVERY district's Shared Drive, so
// one leaked key is an every-district problem and cross-tenant separation rests
// on remembering a guard rather than on anything Google enforces. Giving a
// district its own account fixes that — but only once the district has added it
// to their Shared Drive, which we cannot do for them. Hence the two-step shape
// here: paste the key, then prove it.
function DriveServiceAccountPanel({ tenantId }: { tenantId: string }) {
  const [info, setInfo] = useState<ServiceAccountInfo | null>(null);
  const [fallback, setFallback] = useState(true);
  const [rootConfigured, setRootConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [keyJson, setKeyJson] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [rotated, setRotated] = useState("");
  const [federated, setFederated] = useState("");
  const [workspaceConfigured, setWorkspaceConfigured] = useState(false);
  const [shareGroupMissing, setShareGroupMissing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/drive-service-account`);
      if (!res.ok) {
        // Do NOT leave the defaults standing: "no account, platform fallback
        // available" is a specific claim, and rendering it off a failed request
        // would describe a state nobody checked.
        setError(`Could not load Drive credential state (HTTP ${res.status})`);
        return;
      }
      const d = await res.json();
      setInfo(d.serviceAccount);
      setFallback(d.platformFallbackAvailable);
      setRootConfigured(d.driveRootConfigured);
      setWorkspaceConfigured(d.workspaceGroupsConfigured ?? false);
      // The share-group check is several Google round trips, so it is a second
      // request made after the panel renders. Until it answers, the group reads
      // as present, which is what a failed check reports too.
      setShareGroupMissing(false);
      if (d.shareGroupCheckPending) {
        fetch(`/api/admin/tenants/${tenantId}/drive-service-account?check=shareGroup`)
          .then((r) => (r.ok ? r.json() : null))
          .then((c) => {
            if (c) setShareGroupMissing(c.shareGroupMissing === true);
          })
          .catch(() => {});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load Drive credential state");
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    load();
  }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/drive-service-account`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyJson }),
      });
      const d = await res.json();
      if (!res.ok) {
        // A rejected probe still stored the key, so show the account it belongs
        // to — that address is what has to be shared into the Drive.
        if (d.serviceAccount) setInfo(d.serviceAccount);
        setError(d.error || `HTTP ${res.status}`);
        return;
      }
      setInfo(d.serviceAccount);
      setKeyJson("");
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/drive-service-account`, {
        method: "DELETE",
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d.error || `HTTP ${res.status}`);
        return;
      }
      setInfo(null);
    } catch (err) {
      // Without this a failed request silently left the old account on screen.
      setError(err instanceof Error ? err.message : "Remove failed");
    } finally {
      setBusy(false);
    }
  }

  // Does by hand what tenant creation already attempts. Offered only while
  // there is no account on record, so it is a recovery path rather than a way
  // to swap out a credential a district's Drive access already depends on —
  // the route refuses that case too.
  async function provision() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/admin/tenants/${tenantId}/drive-service-account/provision`,
        { method: "POST" }
      );
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (d.serviceAccount) setInfo(d.serviceAccount);
        setError(d.error || `HTTP ${res.status}`);
        return;
      }
      setInfo(d.serviceAccount);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the service account");
    } finally {
      setBusy(false);
    }
  }

  // Same account, new key. Invisible to the district because their Shared
  // Drive grants membership to the address, which does not change — so this
  // needs no warning about coordinating with them, because there is nothing to
  // coordinate.
  async function rotate() {
    setBusy(true);
    setError("");
    setRotated("");
    try {
      const res = await fetch(
        `/api/admin/tenants/${tenantId}/drive-service-account/rotate`,
        { method: "POST" }
      );
      const d = await res.json().catch(() => ({}));
      // The response carries the account either way: on failure the district
      // has been put back on the key it started with, and showing that is the
      // difference between "nothing to do" and "check whether Drive is broken".
      if (d.serviceAccount) setInfo(d.serviceAccount);
      if (!res.ok) {
        setError(d.error || `HTTP ${res.status}`);
        return;
      }
      setRotated(
        d.oldKeyDeleted
          ? "New key issued and the old one deleted. Nothing changes for the district."
          : "New key issued and in use. The old key could not be deleted from Google Cloud — remove it there when convenient."
      );
      setTimeout(() => setRotated(""), 8000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rotation failed");
    } finally {
      setBusy(false);
    }
  }

  // Same account, different auth mechanism — the address does not change, so
  // like rotate() this is invisible to the district. Safe to run on an
  // unverified account too: convertTenantToFederation() skips the proof step
  // rather than failing, and the district gets proven the normal way (Test
  // connection) afterward.
  async function convertToFederation() {
    setBusy(true);
    setError("");
    setFederated("");
    try {
      const res = await fetch(
        `/api/admin/tenants/${tenantId}/drive-service-account/federate`,
        { method: "POST" }
      );
      const d = await res.json().catch(() => ({}));
      if (d.serviceAccount) setInfo(d.serviceAccount);
      if (!res.ok) {
        setError(d.error || d.reason || `HTTP ${res.status}`);
        return;
      }
      setFederated(
        d.proven
          ? "Converted to workload identity federation and proven — no key remains for this district."
          : `Converted to federation, unproven (${d.note}). It will verify the normal way — Test connection or the next successful upload.`
      );
      setTimeout(() => setFederated(""), 8000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Conversion failed");
    } finally {
      setBusy(false);
    }
  }

  async function provisionShareGroup() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/admin/tenants/${tenantId}/drive-share-group/provision`,
        { method: "POST" }
      );
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(d.error || `HTTP ${res.status}`);
        return;
      }
      setInfo(d.serviceAccount);
      setShareGroupMissing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the share group");
    } finally {
      setBusy(false);
    }
  }

  const shareAddress = shareAddressFor(info);
  const verified = !!info?.verifiedAt;

  return (
    <div
      className="px-5 py-4"
      style={{ background: "var(--surface-warm, #fafaf9)", borderTop: "1px solid var(--border-light)" }}
    >
      <h3 className="font-medium mb-3" style={{ fontSize: "0.9375rem", color: "var(--text)" }}>
        Drive service account
      </h3>

      {loading ? (
        <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>Loading...</p>
      ) : (
        <>
          {/* Current state. Three cases, and they mean different things. */}
          <div className="mb-3" style={{ fontSize: "0.875rem" }}>
            {verified ? (
              <>
                <p style={{ color: "var(--text)" }}>
                  Verified and serving traffic. Districts add{" "}
                  <code style={{ fontSize: "0.8125rem" }}>{shareAddress}</code> to their Shared
                  Drive.
                  <span style={{ color: "var(--text-muted)" }}>
                    {" "}
                    (proven {new Date(info!.verifiedAt!).toLocaleDateString()})
                  </span>
                </p>
                {info!.shareGroupEmail && (
                  <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                    Service account member:{" "}
                    <code style={{ fontSize: "0.75rem" }}>{info!.clientEmail}</code>
                  </p>
                )}
                {/* Safe to say since Phase 4 (docs/drive-tenant-oauth-plan.md
                    §8): every path that touches THIS district's Drive now
                    resolves credentialForTenant — the data path since Phase 3,
                    and as of Phase 4 also the root-folder lookup, the save and
                    test checks, and isDriveFileInTenantScope, the ownership
                    guard ahead of the two DELETE routes. That guard was the
                    last thing that would have failed silently: it resolved
                    under the platform account, so removing that account left
                    it unable to see the drive and every delete dropped the DB
                    row while leaving the file in Drive. It now resolves under
                    the same credential as the delete it guards.

                    `driveClaims` deliberately still runs for this district —
                    see the plan doc for why keeping it is right rather than
                    retiring it. It is a control-DB lookup and needs no Drive
                    access, so it does not hold the platform account here. */}
                <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                  Nothing here depends on the shared platform account any more. You can
                  remove it from this district&apos;s Shared Drive: open the drive in Google
                  Drive → <strong>Manage members</strong> → remove the platform address.
                  Leave this district&apos;s own account above in place.
                </p>
              </>
            ) : info ? (
              <p style={{ color: "var(--warning, #b45309)" }}>
                {info.federated ? "Federated" : "Key stored"} but not yet usable. Add{" "}
                <code style={{ fontSize: "0.8125rem" }}>{shareAddress}</code> to this
                district&apos;s Shared Drive as a Content Manager, then save again to verify.
                Traffic is still using the shared platform account.
              </p>
            ) : (
              <p style={{ color: "var(--text-muted)" }}>
                {fallback
                  ? "Using the shared platform account, which is a member of every district's Drive."
                  : "No Drive credential configured for this district."}
              </p>
            )}
          </div>

          {info && (
            <p className="mb-3" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
              Authentication:{" "}
              {info.federated
                ? "workload identity federation (no key)"
                : "stored key"}
            </p>
          )}

          {/* The address is what gets pasted into Drive's share dialog. */}
          {shareAddress && (
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(shareAddress);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="px-2.5 py-1 rounded-lg mb-3"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.8125rem" }}
            >
              {copied ? "Copied" : "Copy share address"}
            </button>
          )}

          {/* Two states, one button. A record with no group behind it is the
              worse of them: the panel above shows a share address, and every
              setup surface hands it to the district, but Drive cannot resolve
              it — so the button has to be reachable HERE too. Gating it on the
              record being empty is what left one district with no way to get a
              group made. */}
          {info && (!info.shareGroupEmail || shareGroupMissing) && (
            <div className="mb-3">
              <p
                className="mb-2 rounded-lg px-3 py-2"
                style={{
                  color: "var(--warning, #b45309)",
                  background: "var(--warning-bg, #fef3c7)",
                  fontSize: "0.8125rem",
                }}
              >
                {shareGroupMissing ? (
                  <>
                    <strong>{info.shareGroupEmail}</strong> is on record for this district
                    but no such group exists in Workspace. Every setup instruction names
                    that address, and Drive refuses it — sharing fails with &ldquo;there is
                    no Google account associated with this email address&rdquo;. Recreate it
                    below.
                  </>
                ) : (
                  <>
                    No Workspace share group on record — setup instructions show the service
                    account address (<code>{info.clientEmail}</code>) instead of a group email
                    like <code>slug@share.boarddrive.com</code>. Create one below so districts
                    can share with a normal address.
                  </>
                )}
                {!workspaceConfigured && (
                  <>
                    {" "}
                    Workspace group provisioning is not configured — set{" "}
                    <code>DRIVE_SHARE_EMAIL_DOMAIN</code> and{" "}
                    <code>GOOGLE_WORKSPACE_ADMIN_EMAIL</code> with domain-wide delegation
                    (see <code>docs/drive-tenant-oauth-plan.md</code> §14).
                  </>
                )}
              </p>
              <button
                type="button"
                onClick={provisionShareGroup}
                disabled={busy}
                className="px-2.5 py-1 rounded-lg disabled:opacity-50"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem" }}
              >
                {busy && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {busy ? "Creating..." : shareGroupMissing ? "Recreate share group" : "Create share group"}
              </button>
              <p className="mt-1.5" style={{ color: "var(--text-muted)", fontSize: "0.75rem" }}>
                Creates a Workspace group email (e.g. slug@share.boarddrive.com) so districts can
                share with a normal address instead of the service account.
              </p>
            </div>
          )}

          {/* Only for a proven key: rotation rolls back to the current one if
              the new key fails its probe, which is only a safe promise when
              the current one is known to work. */}
          {verified && !info?.federated && (
            <div className="mb-3">
              <button
                type="button"
                onClick={rotate}
                disabled={busy}
                className="px-2.5 py-1 rounded-lg disabled:opacity-50"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem" }}
              >
                {busy && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {busy ? "Rotating..." : "Rotate key"}
              </button>
              <p className="mt-1.5" style={{ color: "var(--text-muted)", fontSize: "0.75rem" }}>
                Issues a new key for the same account and deletes the old one. The address
                doesn&apos;t change, so the district needs to do nothing and won&apos;t notice.
              </p>
              {rotated && (
                <p className="mt-1.5" style={{ color: "var(--success, #15803d)", fontSize: "0.8125rem" }}>
                  {rotated}
                </p>
              )}
            </div>
          )}

          {info && !info.federated && (
            <div className="mb-3">
              <button
                type="button"
                onClick={convertToFederation}
                disabled={busy}
                className="px-2.5 py-1 rounded-lg disabled:opacity-50"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem" }}
              >
                {busy && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {busy ? "Converting..." : "Convert to federation"}
              </button>
              <p className="mt-1.5" style={{ color: "var(--text-muted)", fontSize: "0.75rem" }}>
                Switches this district from a stored key to workload identity federation —
                the account keeps the same address, so the district needs to do nothing.
                Safe to run even before this district&apos;s key is verified.
              </p>
              {federated && (
                <p className="mt-1.5" style={{ color: "var(--success, #15803d)", fontSize: "0.8125rem" }}>
                  {federated}
                </p>
              )}
            </div>
          )}

          {/* Deliberately above the paste box, and only when there is nothing
              on record: minting one here is the easy path, and pasting a key
              from the GCP console is the fallback for when it fails — which is
              the reverse of how this panel read before. */}
          {!info && (
            <div className="mb-3">
              <button
                type="button"
                onClick={provision}
                disabled={busy}
                className="px-3 py-1.5 rounded-lg font-medium disabled:opacity-50"
                style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
              >
                {busy && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {busy ? "Creating..." : "Create service account"}
              </button>
              <p className="mt-1.5" style={{ color: "var(--text-muted)", fontSize: "0.75rem" }}>
                Creates a dedicated Google service account and key for this district — the same
                thing tenant creation attempts on its own. Use it if that step failed. You still
                add the address to their Shared Drive afterwards, then verify.
              </p>
            </div>
          )}

          {!rootConfigured && (
            <p className="mb-2" style={{ color: "var(--warning, #b45309)", fontSize: "0.8125rem" }}>
              This district has no Drive root folder set, so a key cannot be verified yet.
            </p>
          )}

          <form onSubmit={save}>
            <label
              className="block mb-1"
              style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}
            >
              {info?.federated
                ? "Add a key (reverts this district off federation)"
                : info
                  ? "Replace key"
                  : "Service account key"}{" "}
              (JSON from the Google Cloud console)
            </label>
            <textarea
              value={keyJson}
              onChange={(e) => setKeyJson(e.target.value)}
              rows={4}
              placeholder='{"type":"service_account", ...}'
              className="w-full px-2.5 py-1.5 rounded-lg mb-2"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.8125rem", fontFamily: "monospace" }}
            />
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="submit"
                disabled={busy || !keyJson.trim() || !rootConfigured}
                className="px-3 py-1.5 rounded-lg font-medium"
                style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: busy || !keyJson.trim() || !rootConfigured ? 0.6 : 1 }}
              >
                {busy && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {busy ? "Verifying..." : "Save and verify"}
              </button>
              {info && (
                <button
                  type="button"
                  onClick={remove}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--danger)", fontSize: "0.875rem" }}
                >
                  Remove
                </button>
              )}
              {saved && (
                <span style={{ color: "#059669", fontSize: "0.8125rem" }}>
                  Verified — this key can write to the district&apos;s Drive.
                </span>
              )}
            </div>
          </form>
          {error && (
            <p className="mt-2" style={{ color: "var(--danger)", fontSize: "0.8125rem" }}>
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}

// ── Main page ──────────────────────────────────────────────────────
/**
 * On /platform/tenants the list arrives from the server (page.tsx →
 * listPlatformTenants), so the districts are in the first paint instead of a
 * fetch after hydration. The settings modal's Districts panel renders this
 * with no props, entirely in the browser, and it fetches the list itself.
 */
export default function PlatformTenantsClient({
  initialTenants,
  initialSchemaHash = null,
}: {
  initialTenants?: Tenant[];
  initialSchemaHash?: string | null;
} = {}) {
  const [tenants, setTenants] = useState<Tenant[]>(initialTenants ?? []);
  const [loading, setLoading] = useState(initialTenants === undefined);
  const [showAddForm, setShowAddForm] = useState(false);
  const [addName, setAddName] = useState("");
  const [addSlug, setAddSlug] = useState("");
  const [addPlan, setAddPlan] = useState<Plan>("CORE_PORTAL_PRO");
  const [addAdminEmail, setAddAdminEmail] = useState("");
  const [addError, setAddError] = useState("");
  const [addLoading, setAddLoading] = useState(false);
  const [deleteModal, setDeleteModal] = useState<{ id: string; name: string } | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editSlug, setEditSlug] = useState("");
  const [editLoading, setEditLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<{ id: string; message: string } | null>(null);
  const [migratingId, setMigratingId] = useState<string | null>(null);
  const [migrateResult, setMigrateResult] = useState<{ id: string; ok: boolean; message: string } | null>(null);
  const [currentSchemaHash, setCurrentSchemaHash] = useState<string | null>(initialSchemaHash);
  const [fleetMigrating, setFleetMigrating] = useState(false);
  const [fleetResult, setFleetResult] = useState<{ ok: boolean; message: string } | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const serverRendered = initialTenants !== undefined;
  useEffect(() => {
    if (serverRendered) return;
    fetch("/api/admin/tenants")
      .then((r) => r.json())
      .then((data) => {
        setTenants(data.data || []);
        setCurrentSchemaHash(data.currentSchemaHash ?? null);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [serverRendered]);

  function openAddForm() {
    setAddName("");
    setAddSlug("");
    setAddPlan("CORE_PORTAL_PRO");
    setAddAdminEmail("");
    setAddError("");
    setShowAddForm(true);
    setTimeout(() => nameInputRef.current?.focus(), 50);
  }

  function autoSlug(name: string) {
    return name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-");
  }

  async function submitAddTenant(e: React.FormEvent) {
    e.preventDefault();
    setAddError("");
    setAddLoading(true);
    try {
      const res = await fetch("/api/admin/tenants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: addName.trim(),
          slug: addSlug.trim() || autoSlug(addName),
          plan: addPlan,
          ...(addAdminEmail.trim() ? { adminEmail: addAdminEmail.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAddError(data.error || "Failed to create district.");
        return;
      }
      setTenants((prev) => [data.data, ...prev]);
      setShowAddForm(false);
    } catch {
      setAddError("Network error. Please try again.");
    } finally {
      setAddLoading(false);
    }
  }

  const deleteTenant = useCallback(async (id: string) => {
    setDeleteLoading(true);
    setDeleteError("");
    try {
      const res = await fetch(`/api/admin/tenants/${id}`, { method: "DELETE" });
      if (!res.ok) {
        // A 409 from /api/admin/tenants/[tenantId] — most often a dedicated
        // Drive service account or a live Stripe subscription still on
        // record — but this used to fail with no feedback at all: the button
        // just re-enabled with nothing telling the admin why.
        const body = await res.json().catch(() => ({}));
        setDeleteError(body.error || `Could not delete this district (HTTP ${res.status}).`);
        return;
      }
      setTenants((prev) => prev.filter((t) => t.id !== id));
      if (expandedId === id) setExpandedId(null);
      setDeleteModal(null);
      setDeleteConfirmText("");
    } catch {
      setDeleteError("Network error. Please try again.");
    } finally {
      setDeleteLoading(false);
    }
  }, [expandedId]);

  /**
   * Work inside a district as your own member account there: the server
   * checks you have a row in that district and answers its login page, where
   * signing in gives an ordinary district session (see the open-district
   * route for why this is no longer an impersonation overlay).
   */
  async function openDistrict(id: string) {
    setOpeningId(id);
    setOpenError(null);
    const res = await fetch("/api/platform/open-district", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId: id }),
    }).catch(() => null);
    const body = await res?.json().catch(() => ({}));
    if (res?.ok && typeof body?.url === "string") {
      window.location.href = body.url;
      return;
    }
    setOpeningId(null);
    setOpenError({
      id,
      message: body?.error ?? "Could not open this district. Please try again.",
    });
  }

  /**
   * Re-run one district's schema migration (POST .../migrate, the same
   * migrateOneTenant the fleet runs at boot), then re-read the list so the
   * row shows the district's new error — or none.
   */
  async function retryMigration(id: string) {
    setMigratingId(id);
    setMigrateResult(null);
    const res = await fetch(`/api/admin/tenants/${id}/migrate`, { method: "POST" }).catch(() => null);
    const body = await res?.json().catch(() => ({}));
    const list = await fetch("/api/admin/tenants")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    const fresh: Tenant | undefined = list?.data?.find((t: Tenant) => t.id === id);
    if (fresh) setTenants((prev) => prev.map((t) => (t.id === id ? fresh : t)));
    if (list) setCurrentSchemaHash(list.currentSchemaHash ?? null);
    setMigratingId(null);
    setMigrateResult(
      res?.ok
        ? { id, ok: true, message: "Migrated — this district's schema is up to date." }
        : { id, ok: false, message: body?.error ?? "Migration failed. Please try again." }
    );
  }

  /**
   * Run the fleet migrator now (POST /api/admin/tenants/migrate-all — every
   * active district, taking over a lease a stuck run left behind), then
   * re-read the list so each row shows its new state.
   */
  async function runFleetMigration() {
    setFleetMigrating(true);
    setFleetResult(null);
    const res = await fetch("/api/admin/tenants/migrate-all", { method: "POST" }).catch(() => null);
    const body = await res?.json().catch(() => ({}));
    const list = await fetch("/api/admin/tenants")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (list) {
      setTenants(list.data || []);
      setCurrentSchemaHash(list.currentSchemaHash ?? null);
    }
    setFleetMigrating(false);
    setFleetResult(
      res?.ok
        ? { ok: true, message: "Migrations complete — every active district is on the current schema." }
        : { ok: false, message: body?.error ?? "Migration failed. Please try again." }
    );
  }

  async function updateStatus(id: string, status: TenantStatus) {
    const res = await fetch(`/api/admin/tenants/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      const data = await res.json();
      setTenants((prev) => prev.map((t) => (t.id === id ? data.data : t)));
    }
  }

  async function updatePlan(id: string, plan: Plan) {
    const res = await fetch(`/api/admin/tenants/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan }),
    });
    if (res.ok) {
      const data = await res.json();
      setTenants((prev) => prev.map((t) => (t.id === id ? data.data : t)));
    }
  }

  function startEdit(t: Tenant) {
    setEditId(t.id);
    setEditName(t.name);
    setEditSlug(t.slug);
    setDeleteModal(null);
    setDeleteConfirmText("");
  }

  async function submitEdit(id: string) {
    setEditLoading(true);
    try {
      const res = await fetch(`/api/admin/tenants/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editName.trim(), slug: editSlug.trim() }),
      });
      const data = await res.json();
      if (res.ok) {
        setTenants((prev) => prev.map((t) => (t.id === id ? data.data : t)));
        setEditId(null);
      }
    } finally {
      setEditLoading(false);
    }
  }

  function toggleMembers(id: string) {
    setExpandedId(expandedId === id ? null : id);
  }

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      <UpdateAvailableNotice className="mb-6" />
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-8">
        <div>
          <h1
            className="font-semibold tracking-tight heading-accent"
            style={{ fontFamily: "var(--font-display)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
          >
            District Management
          </h1>
          <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
            Manage districts and their members.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={runFleetMigration}
            disabled={fleetMigrating}
            className="px-4 py-2 rounded-lg font-medium transition-colors"
            style={{
              background: "var(--surface)",
              color: "var(--text)",
              border: "1px solid var(--border)",
              fontSize: "0.875rem",
              opacity: fleetMigrating ? 0.6 : 1,
            }}
          >
            {fleetMigrating && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
            {fleetMigrating ? "Running migrations…" : "Run migrations"}
          </button>
          <button
            onClick={openAddForm}
            className="px-4 py-2 rounded-lg font-medium transition-colors"
            style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
          >
            Add District
          </button>
        </div>
      </div>
      {fleetResult && (
        <p
          className="-mt-4 mb-6"
          role="status"
          style={{ color: fleetResult.ok ? "var(--success)" : "var(--danger)", fontSize: "0.875rem" }}
        >
          {fleetResult.message}
        </p>
      )}

      {showAddForm && (
        <div
          className="rounded-xl p-5 mb-6"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
        >
          <h2 className="font-semibold mb-4" style={{ fontSize: "1.0625rem", color: "var(--text)" }}>
            New District
          </h2>
          <form onSubmit={submitAddTenant} className="flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="flex flex-col gap-1 flex-1 min-w-0">
                <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>District Name</label>
                <input
                  ref={nameInputRef}
                  type="text"
                  value={addName}
                  onChange={(e) => {
                    setAddName(e.target.value);
                    if (!addSlug || addSlug === autoSlug(addName)) {
                      setAddSlug(autoSlug(e.target.value));
                    }
                  }}
                  required
                  placeholder="Warren Township Schools"
                  className="px-3 py-2 rounded-lg"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                />
              </div>
              <div className="flex flex-col gap-1 flex-1 min-w-0">
                <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                  URL Slug <span style={{ color: "var(--text-light)" }}>(boarddrive.com/<strong>{addSlug || "slug"}</strong>)</span>
                </label>
                <input
                  type="text"
                  value={addSlug}
                  onChange={(e) => setAddSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                  required
                  placeholder="warren-township"
                  className="px-3 py-2 rounded-lg"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Plan</label>
                <select
                  value={addPlan}
                  onChange={(e) => setAddPlan(e.target.value as Plan)}
                  className="px-3 py-2 rounded-lg"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                >
                  {(Object.keys(assignablePlanLabels) as Plan[]).map((p) => (
                    <option key={p} value={p}>{assignablePlanLabels[p]}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                First Admin Email <span style={{ color: "var(--text-light)" }}>(optional)</span>
              </label>
              <input
                type="email"
                value={addAdminEmail}
                onChange={(e) => setAddAdminEmail(e.target.value)}
                placeholder="admin@district.edu"
                className="px-3 py-2 rounded-lg"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
              />
              <p style={{ fontSize: "0.75rem", color: "var(--text-light)" }}>
                Added as a Superuser. They sign in with Google or a magic link — no password needed. You can also add members after creating the district.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={addLoading}
                className="px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: addLoading ? 0.7 : 1 }}
              >
                {addLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {addLoading ? "Creating..." : "Create District"}
              </button>
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.9375rem" }}
              >
                Cancel
              </button>
            </div>
          </form>
          {addError && (
            <p className="mt-3 text-sm" style={{ color: "var(--danger)" }}>{addError}</p>
          )}
        </div>
      )}

      <div className="space-y-4">
        {loading ? (
          <div
            className="rounded-xl p-8 text-center"
            style={{ background: "var(--card)", border: "1px solid var(--border-light)", color: "var(--text-light)" }}
          >
            Loading districts...
          </div>
        ) : tenants.length === 0 ? (
          <div
            className="rounded-xl p-8 text-center"
            style={{ background: "var(--card)", border: "1px solid var(--border-light)", color: "var(--text-light)" }}
          >
            No districts yet. Click &quot;Add District&quot; to create one.
          </div>
        ) : (
          tenants.map((t) => {
            const sc = statusColors[t.status] ?? unknownBadge;
            const pc = planColors[t.plan] ?? unknownBadge;
            const isEditing = editId === t.id;
            const isExpanded = expandedId === t.id;

            return (
              <div
                key={t.id}
                className="rounded-xl overflow-hidden"
                style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
              >
                <div className="px-5 py-4">
                  <div className="flex flex-col md:flex-row md:items-center gap-3">
                    <div className="flex-1 min-w-0">
                      {isEditing ? (
                        <div className="flex flex-col gap-1.5">
                          <input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="px-2 py-1 rounded-lg"
                            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                          />
                          <input
                            value={editSlug}
                            onChange={(e) => setEditSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                            className="px-2 py-1 rounded-lg"
                            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text-muted)", fontSize: "0.8125rem" }}
                          />
                        </div>
                      ) : (
                        <>
                          <div className="font-medium" style={{ color: "var(--text)", fontSize: "1rem" }}>{t.name}</div>
                          <div style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>/{t.slug}</div>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <select
                        value={t.status}
                        onChange={(e) => updateStatus(t.id, e.target.value as TenantStatus)}
                        className="px-3 py-1.5 rounded-lg font-medium cursor-pointer"
                        style={{ background: sc.bg, color: sc.text, border: "1px solid var(--border-light)", fontSize: "0.875rem" }}
                      >
                        {badgeOptions(statusLabels, t.status).map((s) => (
                          <option key={s.value} value={s.value}>{s.label}</option>
                        ))}
                      </select>
                      <select
                        value={t.plan}
                        onChange={(e) => updatePlan(t.id, e.target.value as Plan)}
                        className="px-3 py-1.5 rounded-lg font-medium cursor-pointer"
                        style={{ background: pc.bg, color: pc.text, border: "1px solid var(--border-light)", fontSize: "0.875rem" }}
                      >
                        {badgeOptions(assignablePlanLabels, t.plan, legacyPlanLabels[t.plan]).map((p) => (
                          <option key={p.value} value={p.value}>{p.label}</option>
                        ))}
                      </select>
                    </div>

                    <div style={{ color: "var(--text-light)", fontSize: "0.875rem", whiteSpace: "nowrap" }}>
                      {new Date(t.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </div>

                    <div className="flex items-center gap-2">
                      {/* Into the district as yourself — the way back out of
                          /platform for an operator who is also a district
                          member. Absent for a suspended district, which has no
                          working session to open. */}
                      {t.status !== "SUSPENDED" && (
                        <button
                          onClick={() => openDistrict(t.id)}
                          disabled={openingId === t.id}
                          className="px-3 py-1 rounded-lg font-medium transition-colors hover:opacity-80"
                          style={{
                            background: "var(--primary-100)",
                            color: "var(--primary-900)",
                            border: "1px solid var(--primary-900)",
                            fontSize: "0.875rem",
                            opacity: openingId === t.id ? 0.6 : 1,
                          }}
                          title={`Work in ${t.name} as your own account there`}
                        >
                          {openingId === t.id && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                          {openingId === t.id ? "Opening…" : "Open"}
                        </button>
                      )}
                      <button
                        onClick={() => toggleMembers(t.id)}
                        className="px-3 py-1 rounded-lg font-medium transition-colors hover:opacity-80"
                        style={{
                          background: isExpanded ? "var(--primary-100)" : "var(--surface)",
                          color: isExpanded ? "var(--primary-900)" : "var(--text-muted)",
                          border: `1px solid ${isExpanded ? "var(--primary-900)" : "var(--border)"}`,
                          fontSize: "0.875rem",
                        }}
                      >
                        Manage
                      </button>
                      {isEditing ? (
                        <>
                          <button
                            onClick={() => submitEdit(t.id)}
                            disabled={editLoading}
                            className="px-3 py-1 rounded-lg font-medium"
                            style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: editLoading ? 0.6 : 1 }}
                          >
                            {editLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                            {editLoading ? "..." : "Save"}
                          </button>
                          <button
                            onClick={() => setEditId(null)}
                            className="px-3 py-1 rounded-lg font-medium"
                            style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => startEdit(t)}
                          className="px-3 py-1 rounded-lg font-medium transition-colors hover:opacity-80"
                          style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
                        >
                          Edit
                        </button>
                      )}
                      <button
                        onClick={() => { setDeleteModal({ id: t.id, name: t.name }); setDeleteConfirmText(""); setDeleteError(""); setEditId(null); }}
                        className="px-3 py-1 rounded-lg font-medium transition-colors hover:opacity-80"
                        style={{ background: "var(--danger-bg, #fef2f2)", color: "var(--danger, #dc2626)", border: "1px solid var(--danger-border, #fecaca)", fontSize: "0.875rem" }}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                  {openError?.id === t.id && (
                    <p className="mt-3" style={{ color: "var(--danger, #dc2626)", fontSize: "0.875rem" }}>
                      {openError.message}
                    </p>
                  )}
                  {/* The fleet migrator records a failure here and moves on, so
                      a district can sit on an old schema with nothing else
                      saying so. A run that never finished records nothing at
                      all, so a schema behind this deployment's journal is
                      flagged too (active districts only — the fleet skips the
                      rest). */}
                  {(t.lastMigrationError || schemaBehind(t, currentSchemaHash)) && (
                    <div
                      className="mt-3 flex flex-col gap-2 rounded-lg px-3 py-2.5 sm:flex-row sm:items-start"
                      style={{ background: "var(--danger-bg)", border: "1px solid var(--border-light)" }}
                    >
                      <div className="min-w-0 flex-1" style={{ fontSize: "0.875rem" }}>
                        <div className="font-medium" style={{ color: "var(--danger)" }}>
                          {t.lastMigrationError ? "Database migration failed" : "Database schema is out of date"}
                        </div>
                        <div className="mt-0.5 break-words font-mono" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                          {t.lastMigrationError ??
                            "This district has not been migrated to this deployment's schema, and no error was recorded."}
                        </div>
                      </div>
                      <button
                        onClick={() => retryMigration(t.id)}
                        disabled={migratingId === t.id}
                        className="shrink-0 px-3 py-1 rounded-lg font-medium transition-colors hover:opacity-80"
                        style={{
                          background: "var(--card)",
                          color: "var(--danger)",
                          border: "1px solid var(--danger)",
                          fontSize: "0.875rem",
                          opacity: migratingId === t.id ? 0.6 : 1,
                        }}
                      >
                        {migratingId === t.id && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                        {migratingId === t.id ? "Migrating…" : t.lastMigrationError ? "Retry migration" : "Run migration"}
                      </button>
                    </div>
                  )}
                  {migrateResult?.id === t.id &&
                    (migrateResult.ok || !(t.lastMigrationError || schemaBehind(t, currentSchemaHash))) && (
                    <p
                      className="mt-3"
                      style={{ color: migrateResult.ok ? "var(--success)" : "var(--danger)", fontSize: "0.875rem" }}
                    >
                      {migrateResult.message}
                    </p>
                  )}
                </div>

                {isExpanded && (
                  <>
                    <MembersPanel tenantId={t.id} />
                    <HostedStoragePanel tenantId={t.id} />
                    <BetaFeaturesPanel tenantId={t.id} />
                    <DriveServiceAccountPanel tenantId={t.id} />
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      {deleteModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(0,0,0,0.5)" }}
          onClick={(e) => { if (e.target === e.currentTarget) { setDeleteModal(null); setDeleteConfirmText(""); } }}
        >
          <div
            className="w-full max-w-md rounded-xl p-6"
            style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-lg, 0 20px 60px rgba(0,0,0,0.2))" }}
          >
            <h2 className="font-semibold mb-1" style={{ fontSize: "1.125rem", color: "var(--text)" }}>
              Delete District
            </h2>
            <p className="mb-4" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              This will permanently delete <strong style={{ color: "var(--text)" }}>{deleteModal.name}</strong> and all of its meetings, members, and data. This cannot be undone.
            </p>
            {deleteError && (
              <p className="mb-4" style={{ color: "var(--danger)", fontSize: "0.8125rem" }}>{deleteError}</p>
            )}
            <p className="mb-2" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
              Type <strong style={{ color: "var(--text)" }}>{deleteModal.name}</strong> to confirm:
            </p>
            <input
              autoFocus
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && deleteConfirmText === deleteModal.name && !deleteLoading) deleteTenant(deleteModal.id); }}
              placeholder={deleteModal.name}
              className="w-full px-3 py-2 rounded-lg mb-4"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => { setDeleteModal(null); setDeleteConfirmText(""); }}
                className="px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.9375rem" }}
              >
                Cancel
              </button>
              <button
                onClick={() => deleteTenant(deleteModal.id)}
                disabled={deleteConfirmText !== deleteModal.name || deleteLoading}
                className="px-4 py-2 rounded-lg font-medium"
                style={{
                  background: "var(--danger, #dc2626)",
                  color: "white",
                  fontSize: "0.9375rem",
                  opacity: deleteConfirmText !== deleteModal.name || deleteLoading ? 0.4 : 1,
                  cursor: deleteConfirmText !== deleteModal.name || deleteLoading ? "not-allowed" : "pointer",
                }}
              >
                {deleteLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {deleteLoading ? "Deleting..." : "Delete District"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
