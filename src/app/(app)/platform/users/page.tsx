"use client";

import { useState, useEffect, useRef } from "react";
import { Role } from "@/lib/types";
import { unknownBadge } from "@/lib/config";
import { Loader2 } from "lucide-react";

// Member rows come from GET /api/admin/tenants/[tenantId]/members — the
// tenant's own users table. Tenant identity comes from the selected tenant,
// not from per-user fields.
interface MemberRow {
  id: string;
  userId: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

interface TenantOption {
  id: string;
  name: string;
  slug: string;
}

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

// Roles the tenant-members API accepts for add/update (see
// /api/admin/tenants/[tenantId]/members — PLATFORM_ADMIN is env-only and
// READER is not assignable).
const assignableRoles: Role[] = [
  "SUPERUSER",
  "ADMIN",
  "BOARD_PRESIDENT",
  "BOARD_MEMBER",
  "STAFF",
  "PUBLIC",
];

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

export default function PlatformUsersPage() {
  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [tenantsLoading, setTenantsLoading] = useState(true);
  const [selectedTenantId, setSelectedTenantId] = useState("");
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [addName, setAddName] = useState("");
  const [addEmail, setAddEmail] = useState("");
  const [addRole, setAddRole] = useState<Role>("STAFF");
  const [addTenantId, setAddTenantId] = useState("");
  const [addError, setAddError] = useState("");
  const [addLoading, setAddLoading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteModal, setDeleteModal] = useState<{ userId: string; email: string; tenantName: string | null } | null>(null);
  const [deleteConfirmEmail, setDeleteConfirmEmail] = useState("");
  const [deleteLoading, setDeleteLoading] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch("/api/admin/tenants")
      .then((r) => r.json())
      .then((data) => {
        const list: TenantOption[] = data.data || [];
        setTenants(list);
        if (list.length > 0) setSelectedTenantId(list[0].id);
        setTenantsLoading(false);
      })
      .catch(() => setTenantsLoading(false));
  }, []);

  useEffect(() => {
    if (!selectedTenantId) return;
    let cancelled = false;
    setMembersLoading(true);
    setConfirmDeleteId(null);
    setDeleteModal(null);
    setDeleteConfirmEmail("");
    fetch(`/api/admin/tenants/${selectedTenantId}/members`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        setMembers(data.data || []);
        setMembersLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setMembers([]);
        setMembersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTenantId]);

  const selectedTenant = tenants.find((t) => t.id === selectedTenantId) ?? null;

  function openAddForm() {
    setAddName("");
    setAddEmail("");
    setAddRole("STAFF");
    setAddTenantId(selectedTenantId || (tenants[0]?.id ?? ""));
    setAddError("");
    setShowAddForm(true);
    setTimeout(() => nameInputRef.current?.focus(), 50);
  }

  function cancelAddForm() {
    setShowAddForm(false);
    setAddError("");
  }

  async function submitAddUser(e: React.FormEvent) {
    e.preventDefault();
    setAddError("");
    if (!addTenantId) { setAddError("Select a district."); return; }
    setAddLoading(true);
    try {
      const res = await fetch(`/api/admin/tenants/${addTenantId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: addName.trim(), email: addEmail.trim(), role: addRole }),
      });
      const data = await res.json();
      if (!res.ok) { setAddError(data.error || "Failed to add user."); return; }
      if (addTenantId === selectedTenantId) {
        setMembers((prev) => [data.data, ...prev]);
      } else {
        // Switch to the tenant the user was added to; the effect refetches.
        setSelectedTenantId(addTenantId);
      }
      setShowAddForm(false);
    } catch {
      setAddError("Network error. Please try again.");
    } finally {
      setAddLoading(false);
    }
  }

  const superuserCount = members.filter((u) => u.role === "SUPERUSER").length;

  async function deleteUser(userId: string, opts?: { isModal?: boolean }) {
    if (opts?.isModal) setDeleteLoading(true);
    try {
      const res = await fetch(`/api/admin/tenants/${selectedTenantId}/members/${userId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setMembers((prev) => prev.filter((u) => u.id !== userId));
      }
    } finally {
      setConfirmDeleteId(null);
      setDeleteModal(null);
      setDeleteConfirmEmail("");
      if (opts?.isModal) setDeleteLoading(false);
    }
  }

  async function impersonateUser(userId: string) {
    const res = await fetch("/api/platform/impersonate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, tenantId: selectedTenantId }),
    });
    if (res.ok) {
      // Hard-redirect through the auth-redirect helper so the JWT picks up the
      // impersonation cookie and the user lands in the target's tenant.
      window.location.href = "/auth/redirect";
      return;
    }
    const data = await res.json().catch(() => ({}));
    alert(data?.error ?? "Failed to start impersonation");
  }

  async function updateUserRole(userId: string, newRole: Role) {
    const res = await fetch(`/api/admin/tenants/${selectedTenantId}/members/${userId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: newRole }),
    });
    if (res.ok) {
      setMembers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, role: newRole } : u))
      );
    }
  }

  // NOTE: email editing and magic links are not available from /platform —
  // the /api/admin/users/[userId] routes are tenant-context only and the
  // tenant-scoped members API only supports role updates. Manage emails from
  // the district's own admin UI instead.

  function renderRoleSelect(u: MemberRow) {
    const colors = roleColors[u.role] ?? unknownBadge;
    const options = assignableRoles.includes(u.role)
      ? assignableRoles
      : [u.role, ...assignableRoles];
    return (
      <select
        value={u.role}
        onChange={(e) => updateUserRole(u.id, e.target.value as Role)}
        className="px-3 py-1.5 rounded-lg font-medium cursor-pointer transition-colors"
        style={{ background: colors.bg, color: colors.text, border: "1px solid var(--border-light)", fontSize: "0.9375rem" }}
      >
        {options.map((r) => (
          <option key={r} value={r}>{roleLabels[r] ?? r}</option>
        ))}
      </select>
    );
  }

  function renderImpersonateButton(u: MemberRow) {
    if (u.role === "PLATFORM_ADMIN") return null;
    return (
      <button
        onClick={() => impersonateUser(u.id)}
        className="px-3 py-1 rounded-lg font-medium transition-colors hover:opacity-80"
        style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
        title={`Sign in as ${u.name}`}
      >
        Impersonate
      </button>
    );
  }

  function renderDeleteCell(u: MemberRow) {
    if (confirmDeleteId === u.id) {
      return (
        <span className="inline-flex items-center gap-2">
          <span style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>Delete?</span>
          <button onClick={() => deleteUser(u.id)} className="px-3 py-1 rounded-lg font-medium" style={{ background: "var(--danger, #dc2626)", color: "white", fontSize: "0.875rem" }}>Yes</button>
          <button onClick={() => setConfirmDeleteId(null)} className="px-3 py-1 rounded-lg font-medium" style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}>No</button>
        </span>
      );
    }
    if (u.role === "SUPERUSER" && superuserCount <= 1) {
      return (
        <button
          onClick={() => { setDeleteModal({ userId: u.id, email: u.email, tenantName: selectedTenant?.name ?? null }); setDeleteConfirmEmail(""); setConfirmDeleteId(null); }}
          className="px-3 py-1 rounded-lg font-medium transition-colors hover:opacity-80"
          style={{ background: "var(--danger-bg, #fef2f2)", color: "var(--danger, #dc2626)", border: "1px solid var(--danger-border, #fecaca)", fontSize: "0.875rem" }}
        >
          Delete
        </button>
      );
    }
    return (
      <button
        onClick={() => { setConfirmDeleteId(u.id); setDeleteModal(null); }}
        className="px-3 py-1 rounded-lg font-medium transition-colors hover:opacity-80"
        style={{ background: "var(--danger-bg, #fef2f2)", color: "var(--danger, #dc2626)", border: "1px solid var(--danger-border, #fecaca)", fontSize: "0.875rem" }}
      >
        Delete
      </button>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-8">
        <div>
          <h1
            className="font-semibold tracking-tight heading-accent"
            style={{ fontFamily: "var(--font-display)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
          >
            User Management
          </h1>
          <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
            Pick a district, then manage its users.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={openAddForm}
            className="px-4 py-2 rounded-lg font-medium transition-colors"
            style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
          >
            Add User
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-1 mb-6">
        <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>District</label>
        <select
          value={selectedTenantId}
          onChange={(e) => setSelectedTenantId(e.target.value)}
          disabled={tenantsLoading || tenants.length === 0}
          className="px-3 py-2 rounded-lg"
          style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem", maxWidth: "24rem" }}
        >
          {tenants.length === 0 ? (
            <option value="">{tenantsLoading ? "Loading districts…" : "No districts"}</option>
          ) : (
            tenants.map((t) => (
              <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>
            ))
          )}
        </select>
      </div>

      {showAddForm && (
        <div
          className="rounded-xl p-5 mb-6"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
        >
          <h2 className="font-semibold mb-4" style={{ fontSize: "1.0625rem", color: "var(--text)" }}>
            Add User
          </h2>
          <form onSubmit={submitAddUser} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>District</label>
              <select
                value={addTenantId}
                onChange={(e) => setAddTenantId(e.target.value)}
                required
                className="px-3 py-2 rounded-lg"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem", maxWidth: "24rem" }}
              >
                <option value="">Select a district…</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>{t.name} ({t.slug})</option>
                ))}
              </select>
            </div>
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="flex flex-col gap-1 flex-1 min-w-0">
                <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Name</label>
                <input
                  ref={nameInputRef}
                  type="text"
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  required
                  placeholder="Full name"
                  className="px-3 py-2 rounded-lg"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                />
              </div>
              <div className="flex flex-col gap-1 flex-1 min-w-0">
                <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Email</label>
                <input
                  type="email"
                  value={addEmail}
                  onChange={(e) => setAddEmail(e.target.value)}
                  required
                  placeholder="user@district.edu"
                  className="px-3 py-2 rounded-lg"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Role</label>
                <select
                  value={addRole}
                  onChange={(e) => setAddRole(e.target.value as Role)}
                  className="px-3 py-2 rounded-lg"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                >
                  {assignableRoles.map((r) => (
                    <option key={r} value={r}>{roleLabels[r]}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={addLoading}
                className="px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: addLoading ? 0.7 : 1 }}
              >
                {addLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {addLoading ? "Adding..." : "Add User"}
              </button>
              <button
                type="button"
                onClick={cancelAddForm}
                className="px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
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

      <div
        className="rounded-xl overflow-hidden"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
      >
        {tenantsLoading || membersLoading ? (
          <div className="p-8 text-center" style={{ color: "var(--text-light)" }}>
            Loading users...
          </div>
        ) : !selectedTenantId ? (
          <div className="p-8 text-center" style={{ color: "var(--text-light)" }}>
            No districts have been created yet.
          </div>
        ) : members.length === 0 ? (
          <div className="p-8 text-center" style={{ color: "var(--text-light)" }}>
            {selectedTenant ? `No users in ${selectedTenant.name} yet.` : "No users have been registered yet."}
          </div>
        ) : (
          <>
            {/* Desktop table */}
            <table className="w-full hidden md:table">
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border-light)" }}>
                  <th className="text-left px-5 py-3 font-medium" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>User</th>
                  <th className="text-left px-5 py-3 font-medium" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>Role</th>
                  <th className="text-left px-5 py-3 font-medium" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>Joined</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody>
                {members.map((u) => (
                  <tr key={u.id} style={{ borderBottom: "1px solid var(--border-light)" }}>
                    <td className="px-5 py-4">
                      <div className="font-medium" style={{ color: "var(--text)", fontSize: "1rem" }}>{u.name}</div>
                      <div style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>{u.email}</div>
                    </td>
                    <td className="px-5 py-4">
                      {renderRoleSelect(u)}
                    </td>
                    <td className="px-5 py-4" style={{ color: "var(--text-light)", fontSize: "0.9375rem" }}>
                      {new Date(u.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </td>
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-2 flex-wrap">
                        {renderImpersonateButton(u)}
                        {renderDeleteCell(u)}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* Mobile cards */}
            <div className="md:hidden divide-y" style={{ borderColor: "var(--border-light)" }}>
              {members.map((u) => (
                <div key={u.id} className="px-4 py-4 space-y-2">
                  <div className="font-medium" style={{ color: "var(--text)", fontSize: "1rem" }}>{u.name}</div>
                  <div style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>{u.email}</div>
                  <div className="flex items-center justify-between pt-1 gap-3 flex-wrap">
                    {renderRoleSelect(u)}
                    <div className="flex flex-col gap-2 items-end">
                      {renderImpersonateButton(u)}
                      {renderDeleteCell(u)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      {deleteModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(0,0,0,0.5)" }}
          onClick={(e) => { if (e.target === e.currentTarget) { setDeleteModal(null); setDeleteConfirmEmail(""); } }}
        >
          <div
            className="w-full max-w-md rounded-xl p-6"
            style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-lg, 0 20px 60px rgba(0,0,0,0.2))" }}
          >
            <h2 className="font-semibold mb-1" style={{ fontSize: "1.125rem", color: "var(--text)" }}>
              Delete User
            </h2>
            <p className="mb-4" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              This is the last superuser
              {deleteModal.tenantName ? <> of <strong style={{ color: "var(--text)" }}>{deleteModal.tenantName}</strong></> : ""}.
              Deleting them will leave the district without a superuser to manage it.
            </p>
            <p className="mb-2" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
              Type <strong style={{ color: "var(--text)" }}>{deleteModal.email}</strong> to confirm:
            </p>
            <input
              autoFocus
              type="email"
              value={deleteConfirmEmail}
              onChange={(e) => setDeleteConfirmEmail(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && deleteConfirmEmail === deleteModal.email && !deleteLoading) deleteUser(deleteModal.userId, { isModal: true }); }}
              placeholder={deleteModal.email}
              className="w-full px-3 py-2 rounded-lg mb-4"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => { setDeleteModal(null); setDeleteConfirmEmail(""); }}
                className="px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.9375rem" }}
              >
                Cancel
              </button>
              <button
                onClick={() => deleteUser(deleteModal.userId, { isModal: true })}
                disabled={deleteConfirmEmail !== deleteModal.email || deleteLoading}
                className="px-4 py-2 rounded-lg font-medium"
                style={{
                  background: "var(--danger, #dc2626)",
                  color: "white",
                  fontSize: "0.9375rem",
                  opacity: deleteConfirmEmail !== deleteModal.email || deleteLoading ? 0.4 : 1,
                  cursor: deleteConfirmEmail !== deleteModal.email || deleteLoading ? "not-allowed" : "pointer",
                }}
              >
                {deleteLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {deleteLoading ? "Deleting..." : "Delete User"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
