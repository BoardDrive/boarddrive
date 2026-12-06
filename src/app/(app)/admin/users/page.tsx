"use client";

import { Fragment, useState, useEffect, useRef } from "react";
import { Loader2, QrCode } from "lucide-react";
import { useRole } from "@/lib/role-context";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import { canEditUserEmails, canSendMagicLink, canSetUserPassword } from "@/lib/permissions";
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from "@/lib/passwords";
import {
  MAGIC_LINK_ROSTER_ROLES,
  MAX_MAGIC_LINK_MESSAGE,
  MAX_MAGIC_LINK_SUBJECT,
} from "@/lib/magic-link-options";
import { magicLinkQrDataUrl } from "@/lib/magic-link-qr";
import { isLoopbackHost } from "@/lib/magic-link-origin";
import { Role } from "@/lib/types";
import { useFeature } from "@/lib/use-feature";
import { HelpRewardParticipantsSection } from "@/components/help-reward-participants";

interface UserRow {
  id: string;
  email: string;
  secondaryEmail?: string | null;
  name: string;
  role: Role;
  createdAt: string;
  lastSeenAt?: string | null;
  /** Signs in with a password (one is set). */
  hasPassword?: boolean;
}

/** True if the given timestamp falls on the viewer's current local calendar day. */
function isToday(iso?: string | null): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

const roleLabels: Record<Role, string> = {
  PLATFORM_ADMIN: "Platform Admin",
  SUPERUSER: "Superuser",
  ADMIN: "Admin",
  BOARD_PRESIDENT: "Board President",
  STAFF: "Staff",
  BOARD_MEMBER: "Board Member",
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

const ALL_ASSIGNABLE_ROLES: Role[] = ["SUPERUSER", "ADMIN", "BOARD_PRESIDENT", "STAFF", "BOARD_MEMBER", "READER"];


/** Mirrors the template defaults in src/ee/auth/send-magic-link.ts. */
function defaultEmailSubject(district: string, includeLink: boolean): string {
  return includeLink ? `Your sign-in link for ${district}` : `A message from ${district}`;
}

/**
 * The option half of a magic-link request body. A blank subject or message is
 * omitted rather than sent empty, so the server falls back to its template.
 */
function emailOptionsBody(subject: string, message: string, includeLink: boolean) {
  return {
    subject: subject.trim() || undefined,
    message: message.trim() || undefined,
    includeLink,
  };
}

/** For the rich-text flavor of the clipboard payload. */
function escapeClipboardHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br/>");
}

type PermRoleKey = "SUPERUSER" | "ADMIN" | "BOARD_PRESIDENT" | "BOARD_MEMBER" | "STAFF" | "READER" | "PUBLIC";
const PERMISSIONS_COLUMNS: PermRoleKey[] = ["SUPERUSER", "ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC"];

type PermCell = boolean | string;
interface PermRow {
  group: string;
  capability: string;
  values: Record<PermRoleKey, PermCell>;
}

const PERMISSIONS_ROWS: PermRow[] = [
  // Published meetings
  {
    group: "Published meetings",
    capability: "View published meetings",
    values: { SUPERUSER: true, ADMIN: true, BOARD_PRESIDENT: true, BOARD_MEMBER: true, STAFF: true, READER: true, PUBLIC: true },
  },
  {
    group: "Published meetings",
    capability: "View private items",
    values: { SUPERUSER: true, ADMIN: true, BOARD_PRESIDENT: true, BOARD_MEMBER: true, STAFF: "Own items", READER: false, PUBLIC: false },
  },
  {
    group: "Published meetings",
    capability: "View private attachments",
    values: { SUPERUSER: true, ADMIN: true, BOARD_PRESIDENT: true, BOARD_MEMBER: true, STAFF: "Own items", READER: false, PUBLIC: false },
  },
  // Draft meetings
  {
    group: "Draft meetings",
    capability: "View draft meetings",
    values: { SUPERUSER: true, ADMIN: true, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: true, READER: false, PUBLIC: false },
  },
  {
    // Board members are the one cell the district controls: "Who sees a
    // meeting in Review" (Settings → Meeting Tools) decides whether they join
    // the president. Stated as the choice rather than resolved live — this
    // table is a static reference and reading the district's setting here
    // would be a fetch for one cell.
    group: "Draft meetings",
    capability: "View meetings in Review",
    values: { SUPERUSER: true, ADMIN: true, BOARD_PRESIDENT: true, BOARD_MEMBER: "If enabled in Settings", STAFF: true, READER: false, PUBLIC: false },
  },
  {
    group: "Draft meetings",
    capability: "Create or delete a meeting",
    values: { SUPERUSER: true, ADMIN: false, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: false, READER: false, PUBLIC: false },
  },
  {
    group: "Draft meetings",
    capability: "Publish a meeting",
    values: { SUPERUSER: true, ADMIN: false, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: false, READER: false, PUBLIC: false },
  },
  // Agenda items
  {
    group: "Agenda items",
    capability: "Add items",
    values: { SUPERUSER: true, ADMIN: true, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: true, READER: false, PUBLIC: false },
  },
  {
    group: "Agenda items",
    capability: "Edit and delete items",
    values: { SUPERUSER: true, ADMIN: true, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: "Own items", READER: false, PUBLIC: false },
  },
  {
    group: "Agenda items",
    capability: "Mark items as ready to publish",
    values: { SUPERUSER: true, ADMIN: true, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: false, READER: false, PUBLIC: false },
  },
  {
    group: "Agenda items",
    capability: "Reassign item owner",
    values: { SUPERUSER: true, ADMIN: true, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: false, READER: false, PUBLIC: false },
  },
  // Settings
  {
    group: "Settings",
    capability: "Manage users (add, role, delete)",
    values: { SUPERUSER: true, ADMIN: false, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: false, READER: false, PUBLIC: false },
  },
  {
    group: "Settings",
    capability: "Edit district settings & branding",
    values: { SUPERUSER: true, ADMIN: false, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: false, READER: false, PUBLIC: false },
  },
  {
    group: "Settings",
    capability: "Configure AI prompts & templates",
    values: { SUPERUSER: true, ADMIN: false, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: false, READER: false, PUBLIC: false },
  },
  {
    group: "Settings",
    capability: "Configure optional Google Drive",
    values: { SUPERUSER: true, ADMIN: false, BOARD_PRESIDENT: false, BOARD_MEMBER: false, STAFF: false, READER: false, PUBLIC: false },
  },
];

function PermCellView({ value }: { value: PermCell }) {
  if (value === true) {
    return (
      <span aria-label="Yes" title="Yes" style={{ color: "var(--accent-700, #047857)", fontWeight: 700 }}>
        ✓
      </span>
    );
  }
  if (value === false) {
    return (
      <span aria-label="No" title="No" style={{ color: "var(--text-light)" }}>
        —
      </span>
    );
  }
  return (
    <span style={{ color: "var(--text-secondary, var(--text))", fontSize: "0.8125rem", fontWeight: 500 }}>
      {value}
    </span>
  );
}

function RoleSelector({
  value,
  onChange,
  roles,
}: {
  value: Role;
  onChange: (r: Role) => void;
  roles: Role[];
}) {
  return (
    <div className="flex flex-col gap-1.5">
      {roles.map((r) => {
        const selected = value === r;
        return (
          <button
            key={r}
            type="button"
            onClick={() => onChange(r)}
            className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors"
            style={{
              border: `1.5px solid ${selected ? "var(--primary-600)" : "var(--border)"}`,
              background: selected ? "var(--primary-50, #f0f4ff)" : "var(--surface)",
              cursor: "pointer",
            }}
          >
            <span
              className="w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center"
              style={{
                borderColor: selected ? "var(--primary-600)" : "var(--border)",
                background: selected ? "var(--primary-600)" : "transparent",
              }}
            >
              {selected && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
            </span>
            <span className="flex-1 font-medium" style={{ fontSize: "0.9375rem", color: "var(--text)" }}>
              {roleLabels[r]}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function PermissionsReference() {
  const [open, setOpen] = useState(false);
  const chevronRef = useRef<HTMLSpanElement>(null);

  // Show me expands this panel via a dedicated event (set true, not toggle) so
  // the spotlight's synthetic click / dismiss handlers can't bounce it shut.
  useEffect(() => {
    const el = chevronRef.current;
    if (!el) return;
    const expand = () => setOpen(true);
    el.addEventListener("help-tour-expand", expand);
    return () => el.removeEventListener("help-tour-expand", expand);
  }, []);

  return (
    <div
      className="rounded-xl mb-6 overflow-hidden"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 px-5 py-4 text-left"
        style={{ color: "var(--text)", fontSize: "1rem", fontWeight: 600, cursor: "pointer", background: "transparent" }}
      >
        <span className="flex items-center gap-2">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
          </svg>
          What can each role see and do?
        </span>
        {/* Help spotlight rings this chevron; Show me expands via
            help-tour-expand (set open, not toggle). aria-expanded is mirrored
            here because the spotlight reads open state off data-tour. */}
        <span
          ref={chevronRef}
          data-tour="users-permissions-ref"
          aria-expanded={open}
          className="flex shrink-0"
        >
          <svg
            className="w-5 h-5 transition-transform"
            style={{ transform: open ? "rotate(180deg)" : "rotate(0deg)", color: "var(--text-muted)" }}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            strokeWidth="2"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </span>
      </button>
      {open && (
        <div className="px-5 pb-5">
          <p className="mb-3" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
            Quick reference for what each role can access.
            Reader gives a named individual read-only access to your published
            meetings when Meeting Tools → Public Agenda Visibility is set to Hidden — same view as the public, but behind a sign-in.
          </p>
          <div className="overflow-x-auto" style={{ border: "1px solid var(--border)", borderRadius: 8 }}>
            <table className="w-full" style={{ borderCollapse: "collapse", fontSize: "0.875rem" }}>
              <thead>
                <tr style={{ background: "var(--primary-900)" }}>
                  <th
                    className="text-left px-3 py-2"
                    style={{ color: "white", fontSize: "0.75rem", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase" }}
                  >
                    Capability
                  </th>
                  {PERMISSIONS_COLUMNS.map((r) => (
                    <th
                      key={r}
                      className="text-center px-3 py-2"
                      style={{ color: "white", fontSize: "0.75rem", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", whiteSpace: "nowrap" }}
                    >
                      <span className="flex items-center justify-center gap-1.5 flex-wrap">
                        {roleLabels[r]}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PERMISSIONS_ROWS.map((row, i) => {
                  const prev = PERMISSIONS_ROWS[i - 1];
                  const startsGroup = !prev || prev.group !== row.group;
                  return (
                    <Fragment key={`${row.group}-${row.capability}`}>
                      {startsGroup && (
                        <tr style={{ background: "var(--surface-warm, var(--surface-container-lowest))" }}>
                          <td
                            colSpan={PERMISSIONS_COLUMNS.length + 1}
                            className="px-3 py-1.5"
                            style={{ color: "var(--text-muted)", fontSize: "0.75rem", fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}
                          >
                            {row.group}
                          </td>
                        </tr>
                      )}
                      <tr style={{ borderTop: "1px solid var(--border-light, var(--border))" }}>
                        <td className="px-3 py-2" style={{ color: "var(--text)" }}>
                          {row.capability}
                        </td>
                        {PERMISSIONS_COLUMNS.map((col) => (
                          <td key={col} className="text-center px-3 py-2">
                            <PermCellView value={row.values[col]} />
                          </td>
                        ))}
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

type ModalType = "role" | "emails" | "login" | "password" | "delete";
type ActiveModal = { type: ModalType; user: UserRow };

function Modal({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.45)" }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl p-6"
        // maxHeight only bites once the content is taller than the viewport —
        // the group roster is the first modal here that can be. Every existing
        // modal is shorter and renders exactly as it did.
        style={{
          background: "var(--card)",
          boxShadow: "0 20px 60px rgba(0,0,0,0.2)",
          maxHeight: "calc(100vh - 2rem)",
          overflowY: "auto",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

function ActionButton({
  onClick,
  disabled,
  label,
  icon,
  variant = "gray",
  dataTour,
}: {
  onClick: () => void;
  disabled?: boolean;
  label: string;
  icon: React.ReactNode;
  variant?: "gray" | "delete";
  dataTour?: string;
}) {
  const isDelete = variant === "delete";
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      data-tour={dataTour}
      className="flex flex-col items-start justify-center gap-1.5 rounded-lg px-3 py-3 transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed"
      style={{
        // At least square; a longer label ("Password") widens its own tile
        // rather than running into the edge.
        minWidth: 84,
        height: 84,
        background: isDelete
          ? "linear-gradient(135deg, var(--primary-700), var(--primary-600))"
          : "var(--surface-container-low)",
        color: isDelete ? "white" : "var(--text-secondary)",
        border: isDelete ? "1px solid var(--border)" : "1px solid var(--border-light)",
        cursor: disabled ? "not-allowed" : "pointer",
      }}
      onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.boxShadow = `inset 0 0 0 999px rgba(0,0,0,${isDelete ? 0.12 : 0.06})`; }}
      onMouseLeave={(e) => { e.currentTarget.style.boxShadow = ""; }}
    >
      {icon}
      <span
        className="leading-tight text-left"
        style={{ fontSize: "1rem", fontWeight: 600, fontFamily: "var(--font-body)" }}
      >
        {label}
      </span>
    </button>
  );
}

/**
 * Non-interactive indicator matching the ActionButton footprint, shown to the
 * left of the action buttons when a user made an authenticated request today.
 */
function ActiveTodayBadge() {
  return (
    <div
      className="flex flex-col items-center justify-center gap-1 rounded-lg shrink-0"
      style={{ width: 84, height: 84, background: "var(--card)", color: "var(--success)" }}
      title="Made an authenticated request today"
    >
      <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="8" r="6" />
        <path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" />
      </svg>
      <span
        className="uppercase leading-tight text-center"
        style={{ fontSize: "0.625rem", fontWeight: 700, letterSpacing: "0.08em", fontFamily: "var(--font-body)" }}
      >
        ACTIVE
        <br />
        TODAY
      </span>
    </div>
  );
}

/**
 * Subject / message / include-link controls, shared by the single-recipient
 * "Send Login Link" modal and the group "Email Board Members" one so the two
 * cannot drift into offering different options for the same email.
 */
function EmailOptionFields({
  subject,
  onSubjectChange,
  message,
  onMessageChange,
  includeLink,
  onIncludeLinkChange,
  recipientLabel,
}: {
  subject: string;
  onSubjectChange: (value: string) => void;
  message: string;
  onMessageChange: (value: string) => void;
  includeLink: boolean;
  onIncludeLinkChange: (value: boolean) => void;
  recipientLabel: string;
}) {
  const labelStyle = { fontSize: "0.8125rem", color: "var(--text-muted)" } as const;
  const countStyle = { fontSize: "0.75rem", color: "var(--text-light)" } as const;
  const fieldStyle = {
    border: "1px solid var(--border)",
    background: "var(--surface)",
    color: "var(--text)",
    fontSize: "0.9375rem",
  } as const;

  return (
    <div className="flex flex-col gap-3 mb-4">
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="magic-link-subject" style={labelStyle}>Subject</label>
          <span style={countStyle}>{subject.length}/{MAX_MAGIC_LINK_SUBJECT}</span>
        </div>
        <input
          id="magic-link-subject"
          type="text"
          value={subject}
          maxLength={MAX_MAGIC_LINK_SUBJECT}
          onChange={(e) => onSubjectChange(e.target.value)}
          className="px-3 py-2 rounded-lg"
          style={fieldStyle}
        />
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="magic-link-message" style={labelStyle}>Message (optional)</label>
          <span style={countStyle}>{message.length}/{MAX_MAGIC_LINK_MESSAGE}</span>
        </div>
        <textarea
          id="magic-link-message"
          value={message}
          rows={4}
          maxLength={MAX_MAGIC_LINK_MESSAGE}
          onChange={(e) => onMessageChange(e.target.value)}
          placeholder="Reminder: the packet for Tuesday's meeting is posted."
          className="px-3 py-2 rounded-lg"
          style={fieldStyle}
        />
        <span style={{ fontSize: "0.75rem", color: "var(--text-light)" }}>
          Appears above the button in the email. Plain text.
        </span>
      </div>

      <div className="rounded-lg px-3 py-2" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
        <label className="flex items-center gap-2" style={{ cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={includeLink}
            onChange={(e) => onIncludeLinkChange(e.target.checked)}
          />
          <span style={{ fontSize: "0.9375rem", color: "var(--text)" }}>Include a one-time sign-in link</span>
        </label>
        <p className="mt-1" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
          {includeLink
            ? `Signs ${recipientLabel} in with one click. Expires in 24 hours.`
            : "Sends the message with a link to the sign-in page instead."}
        </p>
      </div>
    </div>
  );
}

export default function AdminUsersPage() {
  const { role, tenantSlug, districtName, user: currentUser } = useRole();
  const districtLabel = districtName?.trim() || "BoardDrive";
  const apiPrefix = tenantSlug ? `/${tenantSlug}` : "";
  const assignableRoles = ALL_ASSIGNABLE_ROLES;
  // `enabled` folds in the plan and the district's own toggle, so it is the
  // only gate the magic-link entry points need.
  const magicLinks = useFeature(apiPrefix, "magicLinkInvitesEnabled");
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  // One paint for the whole panel: the folder mark holds the space until
  // there is something to show, and holds itself long enough not to blink.
  // See settings-panel-loading.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(!loading);

  // Add user form
  const [showAddForm, setShowAddForm] = useState(false);
  const [addName, setAddName] = useState("");
  const [addEmail, setAddEmail] = useState("");
  const [addRole, setAddRole] = useState<Role>("BOARD_MEMBER");
  const [addError, setAddError] = useState("");
  const [addLoading, setAddLoading] = useState(false);
  // Optional starting password, for districts without email or Google sign-in.
  const [addPassword, setAddPassword] = useState("");
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Modal state
  const [activeModal, setActiveModal] = useState<ActiveModal | null>(null);
  const [modalEmail, setModalEmail] = useState("");
  const [modalSecondaryEmail, setModalSecondaryEmail] = useState("");
  const [modalRole, setModalRole] = useState<Role>("BOARD_MEMBER");
  const [modalLoading, setModalLoading] = useState(false);
  const [modalError, setModalError] = useState("");
  const [modalStatus, setModalStatus] = useState<{ kind: "sent" | "error"; message: string } | null>(null);
  const [modalPassword, setModalPassword] = useState("");
  const [passwordSaved, setPasswordSaved] = useState(false);
  // After a successful role change, show a confirmation reminding the admin
  // that the affected user must sign out and back in for the new role to take
  // effect immediately (otherwise their cached role refreshes on its own TTL).
  const [roleSaved, setRoleSaved] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);
  const [copyLoading, setCopyLoading] = useState(false);
  // Same generate call as Copy Message; showing the token as a QR is the same
  // power as handing the admin the raw link (scan = sign-in as them).
  const [qrLoadingEmail, setQrLoadingEmail] = useState<string | null>(null);
  const [qrView, setQrView] = useState<{ email: string; dataUrl: string; host: string } | null>(null);
  // Sign-in email options for one recipient. `subjectDirty` is what stops the
  // include-link toggle from stomping on a subject the admin typed.
  const [loginSubject, setLoginSubject] = useState("");
  const [loginSubjectDirty, setLoginSubjectDirty] = useState(false);
  const [loginMessage, setLoginMessage] = useState("");
  const [loginIncludeLink, setLoginIncludeLink] = useState(true);
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkSubject, setBulkSubject] = useState("");
  const [bulkSubjectDirty, setBulkSubjectDirty] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");
  const [bulkIncludeLink, setBulkIncludeLink] = useState(true);
  const [bulkSelected, setBulkSelected] = useState<string[]>([]);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ sent: number; failed: { name: string; email: string; error: string }[] } | null>(null);
  const [impersonateError, setImpersonateError] = useState<string | null>(null);

  // Mirrors the ceiling in /api/admin/users/[userId]/magic-link: EMAILING a
  // sign-in link to a peer superuser is fine (it lands in their inbox, not
  // yours), but COPYING one hands you a durable session as them with nothing
  // afterwards to show it wasn't them — platform admins only. Rendering the
  // copy button here anyway would just be a button that always 403s. With the
  // link left out there is nothing to redeem, so that copy is peer-safe.
  const canCopyLoginLink = canSendMagicLink(
    role,
    activeModal?.user.role,
    loginIncludeLink ? "copy" : "copy-no-link"
  );
  // A QR of the public login page is not what this button is for. Hide it
  // when the one-time link is left out; Copy Message still covers that case.
  const canShowLoginQr = canCopyLoginLink && loginIncludeLink;

  useEffect(() => {
    fetch(`${apiPrefix}/api/admin/users`)
      .then((r) => r.json())
      .then((data) => { setUsers(data.data || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [apiPrefix]);

  if (role !== "SUPERUSER" && role !== "PLATFORM_ADMIN") {
    return (
      <div className="max-w-3xl mx-auto px-6 py-16 text-center" style={{ color: "var(--text-muted)" }}>
        <p style={{ fontSize: "1.125rem" }}>You do not have permission to view this page.</p>
      </div>
    );
  }

  function openAddForm() {
    setAddName(""); setAddEmail(""); setAddRole("BOARD_MEMBER"); setAddError(""); setAddPassword("");
    setShowAddForm(true);
    setTimeout(() => nameInputRef.current?.focus(), 50);
  }

  async function submitAddUser(e: React.FormEvent) {
    e.preventDefault();
    if (addLoading) return;
    const withPassword = addPassword !== "" && canSetUserPassword(role, addRole);
    if (withPassword) {
      const problem = newPasswordProblem(addPassword);
      if (problem) { setAddError(problem); return; }
    }
    setAddError(""); setAddLoading(true);
    try {
      const res = await fetch(`${apiPrefix}/api/admin/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: addName.trim(),
          email: addEmail.trim(),
          role: addRole,
          ...(withPassword ? { password: addPassword } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) { setAddError(data.error || "Failed to add user."); return; }
      setUsers((prev) => [{ ...data.data, hasPassword: withPassword }, ...prev]);
      setAddPassword("");
      setShowAddForm(false);
    } catch {
      setAddError("Network error. Please try again.");
    } finally {
      setAddLoading(false);
    }
  }

  const superuserCount = users.filter((u) => u.role === "SUPERUSER").length;

  // The roster the group modal shows, filtered from the users this page has
  // already loaded rather than from a second endpoint.
  const bulkEligible = users.filter((u) => MAGIC_LINK_ROSTER_ROLES.includes(u.role));
  const bulkSelectable = bulkEligible.filter((u) => !!u.email);

  function toggleBulkSelected(userId: string) {
    setBulkSelected((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  }

  function openModal(type: ModalType, user: UserRow) {
    setModalError(""); setModalStatus(null); setModalLoading(false); setRoleSaved(false);
    if (type === "emails") { setModalEmail(user.email); setModalSecondaryEmail(user.secondaryEmail ?? ""); }
    if (type === "role") { setModalRole(user.role); }
    if (type === "password") { setModalPassword(""); setPasswordSaved(false); }
    if (type === "login") {
      setLoginIncludeLink(true);
      setLoginSubject(defaultEmailSubject(districtLabel, true));
      setLoginSubjectDirty(false);
      setLoginMessage("");
      setCopiedEmail(null);
      setQrView(null);
      setQrLoadingEmail(null);
    }
    setActiveModal({ type, user });
  }

  function closeModal() {
    setActiveModal(null); setModalError(""); setModalStatus(null);
    setQrView(null); setQrLoadingEmail(null);
  }

  async function handleRoleSave() {
    if (!activeModal) return;
    setModalLoading(true);
    const res = await fetch(`${apiPrefix}/api/admin/users/${activeModal.user.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: modalRole }),
    });
    if (res.ok) {
      setUsers((prev) => prev.map((u) => u.id === activeModal.user.id ? { ...u, role: modalRole } : u));
      setRoleSaved(true);
    }
    setModalLoading(false);
  }

  async function handlePasswordSave() {
    if (!activeModal || modalLoading) return;
    const problem = newPasswordProblem(modalPassword);
    if (problem) { setModalError(problem); return; }
    setModalError(""); setModalLoading(true);
    try {
      const res = await fetch(`${apiPrefix}/api/admin/users/${activeModal.user.id}/password`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: modalPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setModalError(data.error || "Couldn't set the password."); return; }
      setUsers((prev) => prev.map((u) => u.id === activeModal.user.id ? { ...u, hasPassword: true } : u));
      setModalPassword("");
      setPasswordSaved(true);
    } catch {
      setModalError("Network error. Please try again.");
    } finally {
      setModalLoading(false);
    }
  }

  async function handleEmailsSave() {
    if (!activeModal) return;
    setModalError(""); setModalLoading(true);
    try {
      const res = await fetch(`${apiPrefix}/api/admin/users/${activeModal.user.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: modalEmail.trim(), secondaryEmail: modalSecondaryEmail.trim() || null }),
      });
      const data = await res.json();
      if (!res.ok) { setModalError(data.error || "Failed to update emails."); return; }
      setUsers((prev) => prev.map((u) => u.id === activeModal.user.id ? { ...u, email: data.data.email, secondaryEmail: data.data.secondaryEmail } : u));
      closeModal();
    } catch {
      setModalError("Network error. Please try again.");
    } finally {
      setModalLoading(false);
    }
  }

  async function handleLoginSend(email: string) {
    if (!activeModal) return;
    setModalLoading(true);
    try {
      const res = await fetch(`${apiPrefix}/api/admin/users/${activeModal.user.id}/magic-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, ...emailOptionsBody(loginSubject, loginMessage, loginIncludeLink) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setModalStatus({ kind: "error", message: data.error || "Failed to send magic link." });
      } else {
        setModalStatus({
          kind: "sent",
          message: loginIncludeLink
            ? `Sign-in link sent to ${data.email}.`
            : `Email sent to ${data.email}.`,
        });
      }
    } catch {
      setModalStatus({ kind: "error", message: "Network error. Please try again." });
    } finally {
      setModalLoading(false);
    }
  }

  async function handleLoginCopy(email: string) {
    if (!activeModal) return;
    setCopyLoading(true);
    try {
      const res = await fetch(`${apiPrefix}/api/admin/users/${activeModal.user.id}/magic-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          action: "generate",
          ...emailOptionsBody(loginSubject, loginMessage, loginIncludeLink),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setModalStatus({ kind: "error", message: data.error || "Failed to generate magic link." });
        return;
      }
      // With the link left out, the server minted no token — what there is to
      // copy is the admin's own message plus the district's public sign-in URL.
      const link: string = data.link ?? data.signInUrl;
      const note = loginMessage.trim();
      const lead = data.link ? "Here's your link:" : "Sign in here:";
      const plainText = `${note ? `${note}\n\n` : ""}${lead}\n\n${link}`;
      const htmlText = `${note ? `<p>${escapeClipboardHtml(note)}</p>` : ""}<p>${lead}</p><p><a href="${link}">${link}</a></p>`;
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([plainText], { type: "text/plain" }),
            "text/html": new Blob([htmlText], { type: "text/html" }),
          }),
        ]);
      } catch {
        await navigator.clipboard.writeText(plainText);
      }
      setCopiedEmail(email);
      setTimeout(() => setCopiedEmail(null), 2500);
    } catch {
      setModalStatus({ kind: "error", message: "Failed to copy. Please try again." });
    } finally {
      setCopyLoading(false);
    }
  }

  async function handleLoginShowQr(email: string) {
    if (!activeModal) return;
    setQrLoadingEmail(email);
    try {
      const res = await fetch(`${apiPrefix}/api/admin/users/${activeModal.user.id}/magic-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          action: "generate",
          ...emailOptionsBody(loginSubject, loginMessage, true),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setModalStatus({ kind: "error", message: data.error || "Failed to generate magic link." });
        return;
      }
      const link: string | undefined = data.link;
      if (!link) {
        setModalStatus({ kind: "error", message: "No sign-in link was generated." });
        return;
      }
      const dataUrl = await magicLinkQrDataUrl(link);
      setQrView({ email, dataUrl, host: new URL(link).host });
    } catch {
      setModalStatus({ kind: "error", message: "Failed to make a QR code. Please try again." });
    } finally {
      setQrLoadingEmail(null);
    }
  }

  function openBulkModal() {
    setBulkResult(null);
    setBulkLoading(false);
    setBulkIncludeLink(true);
    setBulkSubject(defaultEmailSubject(districtLabel, true));
    setBulkSubjectDirty(false);
    setBulkMessage("");
    // Everyone eligible starts checked, except the rows there is no address to
    // send to — those can't be selected at all.
    setBulkSelected(bulkEligible.filter((u) => !!u.email).map((u) => u.id));
    setShowBulkModal(true);
  }

  async function handleBulkSend() {
    setBulkLoading(true);
    try {
      const res = await fetch(`${apiPrefix}/api/admin/users/bulk-magic-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userIds: bulkSelected,
          ...emailOptionsBody(bulkSubject, bulkMessage, bulkIncludeLink),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBulkResult({ sent: 0, failed: [{ name: "", email: "", error: data.error || "Failed to send" }] });
      } else {
        setBulkResult(data);
      }
    } catch (err) {
      console.error("[/api/admin/users/bulk-magic-link] send failed:", err);
      setBulkResult({ sent: 0, failed: [{ name: "", email: "", error: "Network error. Please try again." }] });
    } finally {
      setBulkLoading(false);
    }
  }

  async function handleImpersonate(userId: string) {
    setImpersonateError(null);
    try {
      const res = await fetch("/api/platform/impersonate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setImpersonateError(data.error || "Failed to impersonate user.");
        return;
      }
      window.location.href = "/auth/redirect";
    } catch {
      setImpersonateError("Network error. Please try again.");
    }
  }

  async function handleDelete() {
    if (!activeModal) return;
    setModalLoading(true);
    const res = await fetch(`${apiPrefix}/api/admin/users/${activeModal.user.id}`, { method: "DELETE" });
    if (res.ok) {
      setUsers((prev) => prev.filter((u) => u.id !== activeModal.user.id));
      closeModal();
    }
    setModalLoading(false);
  }

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
      {!loadPending && (
        <>
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-8">
          <div>
            <h1
              className="font-semibold tracking-tight heading-accent"
              style={{ fontFamily: "var(--font-display)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
            >
              User Management
            </h1>
            <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
              Add users for credentials or Google sign-in.
            </p>
          </div>
          <div className="flex gap-2 shrink-0">
            {magicLinks.enabled && (
              <button
                onClick={openBulkModal}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg font-medium transition-colors"
                style={{ background: "var(--surface-container-low)", color: "var(--text-secondary)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
              >
                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>
                </svg>
                Email Board Members
              </button>
            )}
            <button
              data-tour="users-add-btn"
              onClick={openAddForm}
              // Greyed out while the Add User tile is open, so there is one
              // Add User button on screen that does something.
              disabled={showAddForm}
              className="px-4 py-2 rounded-lg font-medium transition-colors disabled:cursor-not-allowed"
              style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: showAddForm ? 0.4 : 1 }}
            >
              Add User
            </button>
          </div>
        </div>

        <PermissionsReference />
        </>
      )}

      {showAddForm && (
        <div
          className="rounded-xl p-5 mb-6"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
        >
          <h2 className="font-semibold mb-4" style={{ fontSize: "1.0625rem", color: "var(--text)" }}>Add User</h2>
          <form onSubmit={submitAddUser} className="flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="flex flex-col gap-1 flex-1 min-w-0">
                <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Name</label>
                <input ref={nameInputRef} type="text" value={addName} onChange={(e) => setAddName(e.target.value)} required placeholder="Full name"
                  className="px-3 py-2 rounded-lg" style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }} />
              </div>
              <div className="flex flex-col gap-1 flex-1 min-w-0">
                <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Email</label>
                <input type="email" value={addEmail} onChange={(e) => setAddEmail(e.target.value)} required placeholder="user@district.edu"
                  className="px-3 py-2 rounded-lg" style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }} />
              </div>
              <div className="flex flex-col gap-1 min-w-[160px]">
                <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Role</label>
                <select
                  value={addRole}
                  onChange={(e) => setAddRole(e.target.value as Role)}
                  className="px-3 py-2 rounded-lg"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                >
                  {assignableRoles.map((r) => (
                    <option key={r} value={r}>
                      {roleLabels[r]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {canSetUserPassword(role, addRole) && (
              <div className="flex flex-col gap-1">
                <label htmlFor="add-user-password" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                  Password (optional)
                </label>
                <input
                  id="add-user-password"
                  type="password"
                  autoComplete="new-password"
                  value={addPassword}
                  onChange={(e) => setAddPassword(e.target.value)}
                  placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                  className="px-3 py-2 rounded-lg sm:max-w-sm"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
                />
                <p style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                  For someone who will sign in with a password. Give it to them in person or by phone; they choose their own the first time they sign in.
                </p>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAddForm(false)}
                className="px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.9375rem" }}>
                Cancel
              </button>
              <button type="submit" disabled={addLoading}
                className="px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: addLoading ? 0.7 : 1 }}>
                {addLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {addLoading ? "Adding..." : "Add User"}
              </button>
            </div>
          </form>
          {addError && <p className="mt-3 text-sm" style={{ color: "var(--danger)" }}>{addError}</p>}
        </div>
      )}

      {impersonateError && (
        <div className="mb-4 px-4 py-3 rounded-lg" style={{ background: "var(--danger-bg, #fef2f2)", color: "var(--danger)", fontSize: "0.9375rem", border: "1px solid var(--danger-border, #fecaca)" }}>
          {impersonateError}
        </div>
      )}

      {loadPending ? (
        <SettingsPanelLoading visible={loaderVisible} label="Loading users" />
      ) : users.length === 0 ? (
        <div className="py-16 text-center" style={{ color: "var(--text-light)" }}>No users have been registered yet.</div>
      ) : (
        <div className="flex flex-col gap-4">
          {users.map((u, idx) => {
            const rc = roleColors[u.role];
            const isLastSuperuser = u.role === "SUPERUSER" && superuserCount <= 1;
            return (
              <div
                key={u.id}
                className="rounded-lg overflow-hidden"
                style={{ background: "var(--surface-container-lowest)", boxShadow: "0 2px 8px rgba(0,0,0,0.08), 0 1px 3px rgba(0,0,0,0.06)" }}
              >
                <div className="flex flex-col sm:flex-row sm:items-center gap-4 px-5 py-5">
                  {/* User info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold" style={{ color: "var(--text)", fontSize: "1.0625rem" }}>{u.name}</span>
                      <span
                        className="inline-flex items-center px-2 py-0.5 rounded-md font-semibold uppercase tracking-wider"
                        style={{ fontSize: "0.6875rem", background: rc.bg, color: rc.text }}
                      >
                        {roleLabels[u.role]}
                      </span>
                    </div>
                    <div className="break-all mt-0.5" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>{u.email}</div>
                    {u.secondaryEmail && (
                      <div className="break-all" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>{u.secondaryEmail}</div>
                    )}
                    <div className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                      {isToday(u.lastSeenAt)
                        ? "Last active: today"
                        : u.lastSeenAt
                          ? `Last active: ${new Date(u.lastSeenAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}`
                          : "No recent activity"}
                    </div>
                  </div>

                  {/* Action buttons */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isToday(u.lastSeenAt) && <ActiveTodayBadge />}
                    <ActionButton
                      onClick={() => openModal("role", u)}
                      disabled={u.id === currentUser?.id}
                      dataTour={idx === 0 ? "users-role-col" : undefined}
                      label="Role"
                      icon={
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                        </svg>
                      }
                    />
                    <ActionButton
                      onClick={() => openModal("emails", u)}
                      disabled={!currentUser || !canEditUserEmails({ id: currentUser.id, role }, u)}
                      dataTour={idx === 0 ? "users-emails-col" : undefined}
                      label="Email"
                      icon={
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
                          <circle cx="12" cy="12" r="4"/>
                          <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/>
                        </svg>
                      }
                    />
                    <ActionButton
                      onClick={() => openModal("password", u)}
                      disabled={u.id === currentUser?.id || !canSetUserPassword(role, u.role)}
                      label="Password"
                      icon={
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="4" y="11" width="16" height="10" rx="2"/>
                          <path d="M8 11V7a4 4 0 0 1 8 0v4"/>
                        </svg>
                      }
                    />
                    <div className="relative">
                      <ActionButton
                        onClick={() => magicLinks.enabled && openModal("login", u)}
                        disabled={!magicLinks.enabled}
                        dataTour={idx === 0 ? "users-login-btn" : undefined}
                        label="Login"
                        icon={
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="8" cy="9" r="3"/>
                            <path d="M11 9h8"/>
                            <path d="M16 9v2.5"/>
                            <path d="M19 9v2.5"/>
                            <path strokeWidth="1.25" d="M5,17.2 L5,20.8 M6.56,18.1 L3.44,19.9 M6.56,19.9 L3.44,18.1"/>
                            <path strokeWidth="1.25" d="M12,17.2 L12,20.8 M13.56,18.1 L10.44,19.9 M13.56,19.9 L10.44,18.1"/>
                            <path strokeWidth="1.25" d="M19,17.2 L19,20.8 M20.56,18.1 L17.44,19.9 M20.56,19.9 L17.44,18.1"/>
                          </svg>
                        }
                      />
                    </div>
                    {role === "SUPERUSER" && (
                      <ActionButton
                        onClick={() => handleImpersonate(u.id)}
                        disabled={u.id === currentUser?.id || u.role === "SUPERUSER"}
                        label="Act As"
                        icon={
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
                            <circle cx="9" cy="7" r="4"/>
                            <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
                            <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
                          </svg>
                        }
                      />
                    )}
                    <ActionButton
                      onClick={() => openModal("delete", u)}
                      disabled={isLastSuperuser}
                      variant="delete"
                      dataTour={idx === 0 ? "users-delete-btn" : undefined}
                      label="Delete"
                      icon={
                        <svg className="w-5 h-5" fill="none" stroke="#ef4444" viewBox="0 0 24 24" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3 6h18"/>
                          <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/>
                          <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
                        </svg>
                      }
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modals */}
      {activeModal?.type === "role" && (
        <Modal onClose={closeModal}>
          <h2 className="font-semibold mb-1" style={{ fontSize: "1.125rem", color: "var(--text)" }}>Change Role</h2>
          {roleSaved ? (
            <>
              <p className="mt-1 mb-3" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                <strong>{activeModal.user.name}</strong> is now a {roleLabels[modalRole]}.
              </p>
              <div className="rounded-lg p-3 mb-1" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
                <p style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
                  Ask {activeModal.user.name} to <strong>sign out and sign back in</strong> so the
                  new role takes effect right away. Otherwise it will apply automatically within
                  the hour.
                </p>
              </div>
              <button onClick={closeModal} className="mt-4 px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}>
                Done
              </button>
            </>
          ) : (
            <>
              <p className="mb-4" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                Select a new role for <strong>{activeModal.user.name}</strong>.
              </p>
              <RoleSelector value={modalRole} onChange={setModalRole} roles={assignableRoles} />
              <div className="flex gap-2 mt-4">
                <button
                  onClick={handleRoleSave}
                  disabled={modalLoading || modalRole === activeModal.user.role}
                  className="px-4 py-2 rounded-lg font-medium"
                  style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: (modalLoading || modalRole === activeModal.user.role) ? 0.6 : 1 }}
                >
                  {modalLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                  {modalLoading ? "Saving..." : "Save"}
                </button>
                <button onClick={closeModal} className="px-4 py-2 rounded-lg font-medium"
                  style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </Modal>
      )}

      {activeModal?.type === "emails" && (
        <Modal onClose={closeModal}>
          <h2 className="font-semibold mb-1" style={{ fontSize: "1.125rem", color: "var(--text)" }}>Edit Emails</h2>
          <p className="mb-4" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Update email addresses for <strong>{activeModal.user.name}</strong>.
          </p>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Primary email</label>
              <input type="email" value={modalEmail} onChange={(e) => setModalEmail(e.target.value)} autoFocus placeholder="user@district.edu"
                className="px-3 py-2 rounded-lg"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }} />
            </div>
            <div className="flex flex-col gap-1">
              <label style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Secondary email (optional)</label>
              <input type="email" value={modalSecondaryEmail} onChange={(e) => setModalSecondaryEmail(e.target.value)} placeholder="alternate@district.edu"
                className="px-3 py-2 rounded-lg"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }} />
            </div>
          </div>
          {modalError && <p className="mt-2" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>{modalError}</p>}
          <div className="flex gap-2 mt-4">
            <button onClick={handleEmailsSave} disabled={modalLoading || !modalEmail.trim()}
              className="px-4 py-2 rounded-lg font-medium"
              style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: (modalLoading || !modalEmail.trim()) ? 0.6 : 1 }}>
              {modalLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
              {modalLoading ? "Saving..." : "Save"}
            </button>
            <button onClick={closeModal} className="px-4 py-2 rounded-lg font-medium"
              style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}>
              Cancel
            </button>
          </div>
        </Modal>
      )}

      {activeModal?.type === "login" && (
        <Modal onClose={closeModal}>
          {qrView ? (
            <>
              <h2 className="font-semibold mb-1" style={{ fontSize: "1.125rem", color: "var(--text)" }}>Sign-in QR code</h2>
              <p className="mt-1 mb-3" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                Have <strong>{activeModal.user.name}</strong> scan this with their phone or tablet camera. One-time — after they sign in, it will not work again.
              </p>
              <div
                className="mx-auto flex w-fit flex-col items-center rounded-xl p-4"
                style={{ background: "white", border: "1px solid var(--border)" }}
              >
                {/*
                  A data: URL, not a network image. next/image exists to resize
                  and re-encode a remote asset at a CDN — it can do neither to
                  bytes that are already in the document, and routing it through
                  /_next/image would only re-upload the QR to the optimizer.
                  The code is also rendered at its native size. Plain <img> is
                  the correct element here.
                */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={qrView.dataUrl}
                  alt={`One-time sign-in QR code for ${activeModal.user.name}`}
                  width={280}
                  height={280}
                  className="block"
                />
                <span className="mt-2" style={{ fontSize: "0.75rem", color: "var(--text-muted)", wordBreak: "break-all" }}>
                  {qrView.email}
                </span>
              </div>
              <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                Anyone who scans this signs in as them. Keep it on this screen rather than photographing it to send later.
                {isLoopbackHost(qrView.host) ? (
                  <>
                    {" "}This code opens <strong>{qrView.host}</strong>, which only this computer can reach. A phone or tablet will not be able to sign in from it — email the link instead, or open Settings at this machine&apos;s network address and generate the code again.
                  </>
                ) : (
                  <>
                    {" "}It signs them in at <strong>{qrView.host}</strong>.
                  </>
                )}
              </p>
              <div className="flex gap-2 mt-4">
                <button
                  type="button"
                  onClick={() => setQrView(null)}
                  className="px-4 py-2 rounded-lg font-medium"
                  style={{ background: "var(--primary-900)", color: "white", fontSize: "0.9375rem" }}
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={closeModal}
                  className="px-4 py-2 rounded-lg font-medium"
                  style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
                >
                  Done
                </button>
              </div>
            </>
          ) : (
          <>
          <h2 className="font-semibold mb-1" style={{ fontSize: "1.125rem", color: "var(--text)" }}>Send Login Link</h2>
          {modalStatus ? (
            <>
              <p className="mt-3" style={{ color: modalStatus.kind === "sent" ? "var(--accent-700, #047857)" : "var(--danger)", fontSize: "0.9375rem" }}>
                {modalStatus.message}
              </p>
              <button onClick={closeModal} className="mt-4 px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}>
                Close
              </button>
            </>
          ) : (
            <>
              <p className="mt-1 mb-3" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                Send a magic sign-in link to <strong>{activeModal.user.name}</strong>:
              </p>
              {!canCopyLoginLink && (
                <p
                  className="mb-3 rounded-lg px-3 py-2"
                  style={{ color: "var(--text-muted)", background: "var(--surface)", border: "1px solid var(--border)", fontSize: "0.8125rem" }}
                >
                  You can email a sign-in link to another superuser, but not copy or show a QR
                  for one — either would sign you in as them with no record that it wasn&apos;t them.
                </p>
              )}
              <EmailOptionFields
                subject={loginSubject}
                onSubjectChange={(value) => { setLoginSubject(value); setLoginSubjectDirty(true); }}
                message={loginMessage}
                onMessageChange={setLoginMessage}
                includeLink={loginIncludeLink}
                onIncludeLinkChange={(value) => {
                  setLoginIncludeLink(value);
                  // Re-prefill only while the admin hasn't touched the field —
                  // once they've typed, their subject is theirs.
                  if (!loginSubjectDirty) setLoginSubject(defaultEmailSubject(districtLabel, value));
                }}
                recipientLabel={activeModal.user.name}
              />
              <div className="flex flex-col gap-3">
                {[activeModal.user.email, activeModal.user.secondaryEmail]
                  .filter((e): e is string => !!e)
                  .map((email) => {
                    const actionCount =
                      1 + (canCopyLoginLink ? 1 : 0) + (canShowLoginQr ? 1 : 0) + 1;
                    const actionBtn =
                      "flex min-w-0 w-full items-center justify-center gap-1 px-2 py-2 rounded-lg font-medium text-center leading-tight";
                    return (
                    <div key={email} className="flex flex-col gap-1.5">
                      <span style={{ fontSize: "0.8125rem", color: "var(--text-muted)", wordBreak: "break-all" }}>{email}</span>
                      <div
                        className="grid gap-2"
                        style={{ gridTemplateColumns: `repeat(${actionCount}, minmax(0, 1fr))` }}
                      >
                        <button
                          onClick={() => handleLoginSend(email)}
                          disabled={modalLoading}
                          className={actionBtn}
                          style={{
                            background: "var(--primary-900)",
                            color: "white",
                            fontSize: "0.875rem",
                            opacity: modalLoading ? 0.6 : 1,
                          }}
                        >
                          {modalLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                          {modalLoading ? "Sending…" : "Send Email"}
                        </button>
                        {canCopyLoginLink && (
                        <button
                          onClick={() => handleLoginCopy(email)}
                          disabled={copyLoading}
                          className={actionBtn}
                          style={{
                            background: copiedEmail === email ? "var(--accent-50, #ecfdf5)" : "var(--surface)",
                            color: copiedEmail === email ? "var(--accent-700, #047857)" : "var(--text-muted)",
                            border: `1px solid ${copiedEmail === email ? "var(--accent-300, #6ee7b7)" : "var(--border)"}`,
                            fontSize: "0.875rem",
                            opacity: copyLoading ? 0.6 : 1,
                          }}
                        >
                          {copiedEmail === email ? (
                            <>
                              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                              </svg>
                              Copied!
                            </>
                          ) : (
                            <>
                              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M15.666 3.888A2.25 2.25 0 0013.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 01-.75.75H9a.75.75 0 01-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 01-2.25 2.25H6.75A2.25 2.25 0 014.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 011.927-.184" />
                              </svg>
                              Copy Message
                            </>
                          )}
                        </button>
                        )}
                        {canShowLoginQr && (
                        <button
                          type="button"
                          onClick={() => handleLoginShowQr(email)}
                          disabled={!!qrLoadingEmail}
                          className={actionBtn}
                          style={{
                            background: "var(--surface)",
                            color: "var(--text-muted)",
                            border: "1px solid var(--border)",
                            fontSize: "0.875rem",
                            opacity: qrLoadingEmail ? 0.6 : 1,
                          }}
                        >
                          {qrLoadingEmail === email ? (
                            <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                          ) : (
                            <QrCode className="size-4 shrink-0" strokeWidth={2} />
                          )}
                          {qrLoadingEmail === email ? "Preparing…" : "Show QR Code"}
                        </button>
                        )}
                        <button
                          type="button"
                          onClick={closeModal}
                          className={actionBtn}
                          style={{
                            background: "var(--surface)",
                            color: "var(--text-muted)",
                            border: "1px solid var(--border)",
                            fontSize: "0.875rem",
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                    );
                  })}
              </div>
            </>
          )}
          </>
          )}
        </Modal>
      )}

      {activeModal?.type === "password" && (
        <Modal onClose={closeModal}>
          <h2 className="font-semibold mb-1" style={{ fontSize: "1.125rem", color: "var(--text)" }}>
            {activeModal.user.hasPassword ? "Reset Password" : "Set Password"}
          </h2>
          {passwordSaved ? (
            <>
              <p className="mt-1 mb-3" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                Password set for <strong>{activeModal.user.name}</strong>. Give it to them in person or
                by phone, not by email. They will choose their own the next time they sign in.
              </p>
              <div className="flex gap-2 mt-4">
                <button onClick={closeModal} className="px-4 py-2 rounded-lg font-medium"
                  style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}>
                  Done
                </button>
              </div>
            </>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); void handlePasswordSave(); }}>
              <p className="mt-1 mb-3" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                A password <strong>{activeModal.user.name}</strong> can sign in with.
                {activeModal.user.hasPassword
                  ? " It replaces their current one and signs them out on every device."
                  : " Any sessions they have now end."}{" "}
                They choose their own the next time they sign in.
              </p>
              <label htmlFor="set-user-password" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                New password
              </label>
              <input
                id="set-user-password"
                type="password"
                autoComplete="new-password"
                autoFocus
                value={modalPassword}
                onChange={(e) => setModalPassword(e.target.value)}
                placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                className="mt-1 w-full px-3 py-2 rounded-lg"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
              />
              {modalError && <p className="mt-2 text-sm" style={{ color: "var(--danger)" }}>{modalError}</p>}
              <div className="flex gap-2 mt-4">
                <button type="submit" disabled={modalLoading}
                  aria-busy={modalLoading}
                  className="px-4 py-2 rounded-lg font-medium"
                  style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", opacity: modalLoading ? 0.7 : 1 }}>
                  {modalLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                  {modalLoading ? "Saving..." : "Set Password"}
                </button>
                <button type="button" onClick={closeModal} className="px-4 py-2 rounded-lg font-medium"
                  style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}

      {activeModal?.type === "delete" && (
        <Modal onClose={closeModal}>
          <h2 className="font-semibold mb-1" style={{ fontSize: "1.125rem", color: "var(--text)" }}>Delete User</h2>
          <p className="mt-1 mb-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Are you sure you want to delete <strong>{activeModal.user.name}</strong>?
          </p>
          <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>This action cannot be undone.</p>
          {activeModal.user.role === "SUPERUSER" && superuserCount <= 1 && (
            <p className="mt-2" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>
              This is the last superuser and cannot be deleted.
            </p>
          )}
          <div className="flex gap-2 mt-4">
            <button
              onClick={handleDelete}
              disabled={modalLoading || (activeModal.user.role === "SUPERUSER" && superuserCount <= 1)}
              className="px-4 py-2 rounded-lg font-medium"
              style={{ background: "var(--danger, #dc2626)", color: "white", fontSize: "0.875rem", opacity: modalLoading ? 0.6 : 1 }}
            >
              {modalLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
              {modalLoading ? "Deleting..." : "Delete"}
            </button>
            <button onClick={closeModal} className="px-4 py-2 rounded-lg font-medium"
              style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}>
              Cancel
            </button>
          </div>
        </Modal>
      )}

      {showBulkModal && (
        // Not closable mid-send: the per-recipient results arrive when the
        // request ends, and closing now would lose them.
        <Modal onClose={() => { if (!bulkLoading) setShowBulkModal(false); }}>
          <h2 className="font-semibold mb-1" style={{ fontSize: "1.125rem", color: "var(--text)" }}>
            Email Board Members
          </h2>
          {bulkResult ? (
            <>
              {bulkResult.sent > 0 && (
                <p className="mt-3" style={{ color: "var(--accent-700, #047857)", fontSize: "0.9375rem" }}>
                  {bulkIncludeLink ? "Sign-in link" : "Email"}{bulkResult.sent !== 1 ? "s" : ""} sent to {bulkResult.sent} member{bulkResult.sent !== 1 ? "s" : ""}.
                </p>
              )}
              {bulkResult.failed.length > 0 && (
                <div className="mt-3">
                  <p style={{ color: "var(--danger)", fontSize: "0.875rem", fontWeight: 600 }}>
                    {bulkResult.failed.length} failed:
                  </p>
                  <ul className="mt-1 flex flex-col gap-1">
                    {bulkResult.failed.map((f, i) => (
                      <li key={i} style={{ color: "var(--danger)", fontSize: "0.8125rem" }}>
                        {f.name || f.email || "Unknown"}{f.email ? ` (${f.email})` : ""}: {f.error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <button onClick={() => setShowBulkModal(false)} className="mt-4 px-4 py-2 rounded-lg font-medium"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.9375rem" }}>
                Close
              </button>
            </>
          ) : (
            <>
              <p className="mt-1 mb-3" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                Choose who to email. Board members, board presidents and superusers in your district are listed. Useful to send right before a meeting.
              </p>

              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                  {bulkSelected.length} of {bulkEligible.length} selected
                </span>
                <span className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setBulkSelected(bulkSelectable.map((u) => u.id))}
                    style={{ fontSize: "0.8125rem", color: "var(--primary-900)", fontWeight: 500 }}
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => setBulkSelected([])}
                    style={{ fontSize: "0.8125rem", color: "var(--text-muted)", fontWeight: 500 }}
                  >
                    Clear
                  </button>
                </span>
              </div>

              <div
                className="rounded-lg mb-4 overflow-y-auto"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", maxHeight: "13rem" }}
              >
                {bulkEligible.length === 0 ? (
                  <p className="px-3 py-3" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
                    No board members, board presidents or superusers yet.
                  </p>
                ) : (
                  bulkEligible.map((u) => {
                    const rc = roleColors[u.role];
                    const sendable = !!u.email;
                    return (
                      <label
                        key={u.id}
                        className="flex items-start gap-2 px-3 py-2"
                        style={{
                          borderBottom: "1px solid var(--border-light)",
                          cursor: sendable ? "pointer" : "not-allowed",
                          opacity: sendable ? 1 : 0.55,
                        }}
                      >
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={sendable && bulkSelected.includes(u.id)}
                          disabled={!sendable}
                          onChange={() => toggleBulkSelected(u.id)}
                        />
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center gap-2 flex-wrap">
                            <span style={{ fontSize: "0.9375rem", color: "var(--text)", fontWeight: 500 }}>{u.name}</span>
                            <span
                              className="inline-flex items-center px-2 py-0.5 rounded-md font-semibold uppercase tracking-wider"
                              style={{ fontSize: "0.6875rem", background: rc.bg, color: rc.text }}
                            >
                              {roleLabels[u.role]}
                            </span>
                          </span>
                          <span className="block break-all" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                            {u.email || "No email on file"}
                          </span>
                        </span>
                        {!sendable && (
                          <span className="shrink-0" style={{ fontSize: "0.75rem", color: "var(--danger)" }}>
                            Can&apos;t send
                          </span>
                        )}
                      </label>
                    );
                  })
                )}
              </div>

              <EmailOptionFields
                subject={bulkSubject}
                onSubjectChange={(value) => { setBulkSubject(value); setBulkSubjectDirty(true); }}
                message={bulkMessage}
                onMessageChange={setBulkMessage}
                includeLink={bulkIncludeLink}
                onIncludeLinkChange={(value) => {
                  setBulkIncludeLink(value);
                  if (!bulkSubjectDirty) setBulkSubject(defaultEmailSubject(districtLabel, value));
                }}
                recipientLabel="each member"
              />

              <div className="flex gap-2">
                <button
                  onClick={handleBulkSend}
                  disabled={bulkLoading || bulkSelected.length === 0}
                  className="px-4 py-2 rounded-lg font-medium"
                  style={{
                    background: "var(--primary-900)",
                    color: "white",
                    fontSize: "0.875rem",
                    opacity: bulkLoading || bulkSelected.length === 0 ? 0.6 : 1,
                    cursor: bulkSelected.length === 0 ? "not-allowed" : "pointer",
                  }}
                >
                  {bulkLoading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                  {bulkLoading
                    ? "Sending…"
                    : `Send to ${bulkSelected.length} ${bulkSelected.length === 1 ? "member" : "members"}`}
                </button>
                <button onClick={() => setShowBulkModal(false)} disabled={bulkLoading} className="px-4 py-2 rounded-lg font-medium disabled:opacity-50"
                  style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.9375rem" }}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </Modal>
      )}

      {!loadPending && <HelpRewardParticipantsSection />}
    </div>
  );
}
