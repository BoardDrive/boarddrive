"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Loader2, Mail, QrCode } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { canSendMagicLink } from "@/lib/permissions";
import { MAGIC_LINK_ROSTER_ROLES } from "@/lib/magic-link-options";
import { magicLinkQrDataUrl } from "@/lib/magic-link-qr";
import { isLoopbackHost } from "@/lib/magic-link-origin";
import type { Role } from "@/lib/types";

/** Which selection model the roster is using. */
type Mode = "one" | "group";

interface Recipient {
  id: string;
  name: string;
  email: string;
  role: Role;
}

interface BulkFailure {
  userId?: string;
  name: string;
  email: string;
  error: string;
}

const ROLE_ABBR: Partial<Record<Role, string>> = {
  SUPERUSER: "SU",
  BOARD_PRESIDENT: "BP",
  BOARD_MEMBER: "BM",
};

const ROLE_STYLE: Partial<Record<Role, { bg: string; text: string }>> = {
  SUPERUSER: { bg: "var(--danger-bg)", text: "var(--danger)" },
  BOARD_PRESIDENT: { bg: "#dbeafe", text: "#0c4a6e" },
  BOARD_MEMBER: { bg: "var(--warning-bg)", text: "var(--warning)" },
};

const BORDER = "1px solid var(--border)";

/**
 * Login Help — the board-table half of the Settings → Users magic-link tools.
 *
 * Deliberately narrower than Settings: there is no subject or message field,
 * so every send is the district's standard sign-in email. That is what makes
 * this a two-click errand during a meeting rather than a compose screen.
 * Anyone who needs to say something alongside the link still has Settings.
 *
 * The two modes are not symmetrical, and that asymmetry is the design: a bulk
 * send mints a separate one-time token per person, so there is no single
 * message to copy and no single code to show. Group therefore has one verb
 * (email) where One person has three (email, copy, QR).
 *
 * THE FRAME DOES NOT MOVE. The panel is a fixed 896 x 580, and every row of
 * the left column has a fixed height except the roster — which is also the
 * only thing that scrolls, so it absorbs every difference between the two
 * modes. Each column gets exactly one 28px row above its box (the left
 * labelled, the right empty, since the QR label lives inside its own box), so
 * the two box top edges stay on one line. Three consequences worth keeping:
 *
 *  - the status line is always reserved, so "Sign-in link sent to…" appears in
 *    place instead of shoving the roster up by a line;
 *  - Group's count and select-all links ride the label row rather than a
 *    second line of their own;
 *  - a group send renders its result INSIDE the roster region, because that is
 *    the one part of the panel already free to change size.
 *
 * The dialog is centred, so any height or width change moves both edges and
 * the row under the cursor jumps. At a board table that costs more than the
 * roster scrolling at about five people.
 */
export default function LoginHelpDialog({
  prefix,
  actorRole,
  districtName,
  onClose,
}: {
  prefix: string;
  actorRole: Role;
  districtName?: string | null;
  onClose: () => void;
}) {
  // Opens on the urgent case: someone is standing here without their sign-in.
  const [mode, setMode] = useState<Mode>("one");
  const [people, setPeople] = useState<Recipient[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [pickedId, setPickedId] = useState<string | null>(null);
  const [qr, setQr] = useState<{ dataUrl: string; host: string } | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  const [busy, setBusy] = useState(false);
  // Copy, Email and Show code each mint a single-use sign-in token (or send
  // mail). State alone does not stop a fast double-click — the button is still
  // live until the next render — so one ref refuses a second request while any
  // of them is running.
  const inFlight = useRef(false);
  const [status, setStatus] = useState<{ kind: "sent" | "error"; message: string } | null>(null);

  const [selected, setSelected] = useState<string[]>([]);
  const [bulkResult, setBulkResult] = useState<{ sent: number; failed: BulkFailure[] } | null>(null);

  const districtLabel = districtName?.trim() || "BoardDrive";

  useEffect(() => {
    let live = true;
    fetch(`${prefix}/api/admin/users`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        if (!live) return;
        const rows: Recipient[] = (data.data || [])
          .filter((u: Recipient) => MAGIC_LINK_ROSTER_ROLES.includes(u.role) && !!u.email)
          .map((u: Recipient) => ({ id: u.id, name: u.name, email: u.email, role: u.role }));
        setPeople(rows);
        setSelected(rows.map((r) => r.id));
      })
      .catch(() => {
        if (live) setLoadError("Couldn't load the board roster.");
      });
    return () => {
      live = false;
    };
  }, [prefix]);

  // Memoised so the empty fallback isn't a fresh array on every render, which
  // would defeat the two useMemos below it.
  const roster = useMemo(() => people ?? [], [people]);
  const picked = useMemo(() => roster.find((p) => p.id === pickedId) ?? null, [roster, pickedId]);

  // The same ceiling the route enforces: emailing a peer superuser is fine (it
  // lands in their inbox), but copying a link or showing a code for one hands
  // the caller a session as them with nothing afterwards to show it wasn't
  // them. Read from the shared helper so this screen and the 403 agree.
  const canHoldTheirLink = picked ? canSendMagicLink(actorRole, picked.role, "copy") : false;

  function pick(id: string) {
    setPickedId(id);
    setQr(null);
    setQrLoading(false);
    setCopied(false);
    setStatus(null);
  }

  function switchMode(next: Mode) {
    setMode(next);
    setStatus(null);
    setBulkResult(null);
  }

  async function generate(person: Recipient): Promise<string | null> {
    const res = await fetch(`${prefix}/api/admin/users/${person.id}/magic-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // No subject, message or includeLink: omitted means the server's own
      // template and a minted link, the only email this surface sends.
      body: JSON.stringify({ email: person.email, action: "generate" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatus({ kind: "error", message: data.error || "Couldn't create a sign-in link." });
      return null;
    }
    if (!data.link) {
      setStatus({ kind: "error", message: "No sign-in link was created." });
      return null;
    }
    return data.link as string;
  }

  async function showQr() {
    if (!picked || inFlight.current) return;
    inFlight.current = true;
    setQrLoading(true);
    setStatus(null);
    try {
      const link = await generate(picked);
      if (!link) return;
      setQr({ dataUrl: await magicLinkQrDataUrl(link), host: new URL(link).host });
    } catch {
      setStatus({ kind: "error", message: "Couldn't make a QR code. Please try again." });
    } finally {
      inFlight.current = false;
      setQrLoading(false);
    }
  }

  async function copyLink() {
    if (!picked || inFlight.current) return;
    inFlight.current = true;
    setCopying(true);
    setStatus(null);
    try {
      const link = await generate(picked);
      if (!link) return;
      const plain = `Here's your sign-in link:\n\n${link}`;
      const html = `<p>Here's your sign-in link:</p><p><a href="${link}">${link}</a></p>`;
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([plain], { type: "text/plain" }),
            "text/html": new Blob([html], { type: "text/html" }),
          }),
        ]);
      } catch {
        await navigator.clipboard.writeText(plain);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setStatus({ kind: "error", message: "Couldn't copy. Please try again." });
    } finally {
      inFlight.current = false;
      setCopying(false);
    }
  }

  async function emailOne() {
    if (!picked || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch(`${prefix}/api/admin/users/${picked.id}/magic-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: picked.email }),
      });
      const data = await res.json().catch(() => ({}));
      setStatus(
        res.ok
          ? { kind: "sent", message: `Sign-in link sent to ${data.email || picked.email}.` }
          : { kind: "error", message: data.error || "Couldn't send the email." }
      );
    } catch {
      setStatus({ kind: "error", message: "Network error. Please try again." });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function emailGroup() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const res = await fetch(`${prefix}/api/admin/users/bulk-magic-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userIds: selected }),
      });
      const data = await res.json().catch(() => ({}));
      setBulkResult(
        res.ok
          ? data
          : { sent: 0, failed: [{ name: "", email: "", error: data.error || "Couldn't send." }] }
      );
    } catch {
      setBulkResult({
        sent: 0,
        failed: [{ name: "", email: "", error: "Network error. Please try again." }],
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  /**
   * The one member a group send could not reach who a code WOULD reach — which
   * is the only reason the right column has anything to offer in Group mode.
   * Matched by the id the route now returns rather than by name.
   */
  const codeCouldHelp = useMemo(() => {
    if (!bulkResult) return null;
    for (const failure of bulkResult.failed) {
      if (!failure.userId) continue;
      const person = roster.find((p) => p.id === failure.userId);
      if (person && canSendMagicLink(actorRole, person.role, "copy")) return person;
    }
    return null;
  }, [bulkResult, roster, actorRole]);

  const statusLine =
    status ??
    (mode === "one" && picked && !canHoldTheirLink
      ? {
          kind: "error" as const,
          message: `Another superuser — you can email, but not hold their link.`,
        }
      : mode === "group" && bulkResult && bulkResult.sent > 0
        ? { kind: "sent" as const, message: "Each member got their own one-time link." }
        : null);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* 896 x 580, fixed. Fluid below md only as a fallback — the sidebar
          button that opens this is itself desktop-only. */}
      <DialogContent
        showCloseButton
        className="w-full max-w-4xl md:h-[580px]"
        style={{ border: "1px solid var(--border-light)" }}
      >
        <div className="flex h-full flex-col gap-4 p-6">
          <div className="flex h-10 shrink-0 items-center gap-3 pr-10">
            <DialogTitle
              className="flex-1 font-bold"
              style={{ fontFamily: "var(--font-display)", fontSize: "1.375rem", color: "var(--text)" }}
            >
              Login Help
            </DialogTitle>
            <div
              className="flex gap-1 rounded-lg p-1"
              style={{ background: "var(--surface-container-low)" }}
              role="group"
              aria-label="Who needs help"
            >
              {(["one", "group"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => switchMode(m)}
                  aria-pressed={mode === m}
                  className="rounded-md transition-colors"
                  style={{
                    padding: "0.35rem 0.9rem",
                    fontSize: "0.9375rem",
                    fontWeight: 600,
                    color: mode === m ? "var(--primary-900)" : "var(--text-muted)",
                    background: mode === m ? "var(--surface-container-lowest)" : "transparent",
                    boxShadow: mode === m ? "0 1px 2px rgba(0,32,69,.14)" : undefined,
                  }}
                >
                  {m === "one" ? "One person" : "Group"}
                </button>
              ))}
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
            {/* ── Left: who, and what to do about them ───────────────────── */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
              <div className="flex h-7 shrink-0 items-center justify-between gap-2">
                <span style={LABEL}>
                  {bulkResult ? "Sent" : mode === "one" ? "Who needs help?" : "Who gets an email?"}
                </span>
                {bulkResult ? (
                  <button
                    type="button"
                    onClick={() => setBulkResult(null)}
                    style={{ ...LINK, color: "var(--primary-900)" }}
                  >
                    Back to the list
                  </button>
                ) : mode === "group" ? (
                  <span className="flex items-center gap-3">
                    <span style={{ fontSize: "0.875rem", color: "var(--text-light)" }}>
                      {selected.length} of {roster.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelected(roster.map((p) => p.id))}
                      style={{ ...LINK, color: "var(--primary-900)" }}
                    >
                      Select all
                    </button>
                    <button type="button" onClick={() => setSelected([])} style={LINK}>
                      Clear
                    </button>
                  </span>
                ) : null}
              </div>

              {/* The only region that scrolls, and the only one that changes
                  size — which is why the send result renders here. */}
              <div
                className="min-h-0 flex-1 overflow-y-auto rounded-lg"
                style={{ border: BORDER, background: "var(--surface-container-lowest)" }}
              >
                {bulkResult ? (
                  <div className="flex flex-col gap-2 px-4 py-3">
                    {bulkResult.sent > 0 && (
                      <span style={{ fontSize: "1rem", fontWeight: 600, color: "var(--accent-700)" }}>
                        Sign-in link{bulkResult.sent === 1 ? "" : "s"} sent to {bulkResult.sent}{" "}
                        member{bulkResult.sent === 1 ? "" : "s"}.
                      </span>
                    )}
                    {bulkResult.failed.length > 0 && (
                      <>
                        <span style={{ fontSize: "0.9375rem", color: "var(--danger)" }}>
                          {bulkResult.failed.length} failed:
                        </span>
                        {bulkResult.failed.map((f, i) => (
                          <span key={i} style={{ fontSize: "0.9375rem", color: "var(--danger)" }}>
                            {f.name || f.email || "Unknown"}
                            {f.email ? ` (${f.email})` : ""}: {f.error}
                          </span>
                        ))}
                      </>
                    )}
                  </div>
                ) : loadError ? (
                  <p className="px-4 py-4" style={{ color: "var(--danger)", fontSize: "1rem" }}>
                    {loadError}
                  </p>
                ) : !people ? (
                  <p className="px-4 py-4" style={{ color: "var(--text-muted)", fontSize: "1rem" }}>
                    Loading the board roster…
                  </p>
                ) : roster.length === 0 ? (
                  <p className="px-4 py-4" style={{ color: "var(--text-muted)", fontSize: "1rem" }}>
                    Nobody on the board has an email address on file yet.
                  </p>
                ) : (
                  roster.map((p) => {
                    const isPicked = mode === "one" && p.id === pickedId;
                    return (
                      <label
                        key={p.id}
                        className="flex cursor-pointer items-center gap-3 px-3 py-2.5"
                        style={{
                          borderBottom: "1px solid var(--border-light)",
                          background: isPicked ? "var(--primary-100)" : "transparent",
                          boxShadow: isPicked ? "inset 3px 0 0 var(--primary-900)" : undefined,
                        }}
                      >
                        {mode === "one" ? (
                          <input
                            type="radio"
                            name="login-help-person"
                            className="size-4"
                            checked={p.id === pickedId}
                            onChange={() => pick(p.id)}
                          />
                        ) : (
                          <input
                            type="checkbox"
                            className="size-4"
                            checked={selected.includes(p.id)}
                            onChange={() =>
                              setSelected((prev) =>
                                prev.includes(p.id)
                                  ? prev.filter((id) => id !== p.id)
                                  : [...prev, p.id]
                              )
                            }
                          />
                        )}
                        <span className="min-w-0 flex-1">
                          <span
                            className="block truncate"
                            style={{ fontSize: "1rem", fontWeight: 600, color: "var(--text)" }}
                          >
                            {p.name}
                          </span>
                          <span
                            className="block truncate"
                            style={{ fontSize: "0.875rem", color: "var(--text-light)" }}
                          >
                            {p.email}
                          </span>
                        </span>
                        <RolePill role={p.role} />
                      </label>
                    );
                  })
                )}
              </div>

              {/* 44px in both modes, whether it holds one button or two. */}
              <div className="flex h-11 shrink-0 gap-2.5">
                {bulkResult ? (
                  <button type="button" onClick={onClose} className={GHOST_BTN} style={ghostStyle()}>
                    Close
                  </button>
                ) : mode === "one" ? (
                  <>
                    <button
                      type="button"
                      onClick={emailOne}
                      disabled={!picked || busy || copying}
                      className={`${PRIMARY_BTN} flex-1`}
                      style={{
                        background: "var(--primary-900)",
                        color: "white",
                        opacity: !picked || busy || copying ? 0.45 : 1,
                        cursor: picked ? "pointer" : "not-allowed",
                      }}
                    >
                      {busy ? (
                        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                      ) : (
                        <Mail className="size-4 shrink-0" strokeWidth={1.9} />
                      )}
                      {busy ? "Sending…" : picked ? `Email ${firstName(picked.name)} a link` : "Email a link"}
                    </button>
                    <button
                      type="button"
                      onClick={copyLink}
                      disabled={!picked || !canHoldTheirLink || copying || busy}
                      aria-busy={copying || undefined}
                      className={`${GHOST_BTN} flex-1`}
                      style={ghostStyle(copied, !picked || !canHoldTheirLink)}
                    >
                      {copying ? (
                        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                      ) : (
                        <Copy className="size-4 shrink-0" strokeWidth={1.9} />
                      )}
                      {copying ? "Preparing…" : copied ? "Copied!" : "Copy message"}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={emailGroup}
                    disabled={busy || selected.length === 0}
                    className={`${PRIMARY_BTN} flex-1`}
                    style={{
                      background: "var(--primary-900)",
                      color: "white",
                      opacity: busy || selected.length === 0 ? 0.45 : 1,
                      cursor: selected.length === 0 ? "not-allowed" : "pointer",
                    }}
                  >
                    {busy ? (
                      <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                    ) : (
                      <Mail className="size-4 shrink-0" strokeWidth={1.9} />
                    )}
                    {busy
                      ? "Sending…"
                      : `Email ${selected.length} ${selected.length === 1 ? "member" : "members"}`}
                  </button>
                )}
              </div>

              {/* Always 20px, so a message appears in place rather than
                  shoving the roster up a line. */}
              <div
                className="h-5 shrink-0 truncate"
                style={{
                  fontSize: "0.875rem",
                  lineHeight: "1.25rem",
                  color: statusLine?.kind === "sent" ? "var(--accent-700)" : "var(--danger)",
                }}
              >
                {statusLine?.message ?? ""}
              </div>

              <div
                className="flex shrink-0 flex-col rounded-lg px-3 py-2"
                style={{ border: BORDER, background: "var(--surface)" }}
              >
                <span style={{ fontSize: "0.875rem", color: "var(--text)" }}>
                  <strong style={{ fontWeight: 600 }}>Subject</strong> Your sign-in link for{" "}
                  {districtLabel}
                </span>
                <span style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                  Standard sign-in email{mode === "group" ? ", one link each" : ""}. Expires in 24
                  hours, single use. Add a note from Settings → Users.
                </span>
              </div>
            </div>

            {/* ── Right: the code. Its label lives inside the box, and only
                   while the box is empty. ──────────────────────────────── */}
            <div className="flex min-h-0 w-full flex-col gap-2.5 md:w-[330px] md:shrink-0">
              <div className="h-7 shrink-0" aria-hidden />
              {qr && mode === "one" ? (
                <div
                  className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg p-4"
                  style={{ border: BORDER, background: "white" }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={qr.dataUrl}
                    alt={`One-time sign-in QR code for ${picked?.name ?? "this member"}`}
                    width={220}
                    height={220}
                    className="block max-w-full"
                  />
                  {/* The caption slot carries the loopback warning in place of
                      the address when it applies — a code pointing at
                      localhost cannot be reached by a phone, and nothing else
                      on screen would say so. */}
                  {isLoopbackHost(qr.host) ? (
                    <span
                      className="text-center"
                      style={{ fontSize: "0.8125rem", color: "var(--danger)" }}
                    >
                      Opens {qr.host} — only this computer can reach it. Email the link instead.
                    </span>
                  ) : (
                    <span
                      className="text-center"
                      style={{ fontSize: "0.8125rem", color: "var(--text-muted)", wordBreak: "break-all" }}
                    >
                      {picked?.email}
                    </span>
                  )}
                </div>
              ) : (
                <div
                  className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg p-4 text-center"
                  style={{ border: "1px dashed var(--border)", background: "var(--surface)" }}
                >
                  <span style={LABEL}>QR code</span>
                  <QrCode
                    className="size-10"
                    strokeWidth={1.5}
                    style={{ color: "var(--text-light)", opacity: 0.55 }}
                    aria-hidden
                  />
                  <QrBoxBody
                    mode={mode}
                    picked={picked}
                    canHoldTheirLink={canHoldTheirLink}
                    qrLoading={qrLoading}
                    codeCouldHelp={codeCouldHelp}
                    onShowQr={showQr}
                    onSwitchToOne={() => switchMode("one")}
                    onHelpFailed={(person) => {
                      switchMode("one");
                      pick(person.id);
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const LABEL = {
  fontSize: "0.8125rem",
  fontWeight: 700,
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: "var(--text-light)",
} as const;

const LINK = { fontSize: "0.875rem", fontWeight: 600, color: "var(--text-muted)" } as const;

const PRIMARY_BTN =
  "flex min-w-0 items-center justify-center gap-2 rounded-lg px-3 text-[0.9375rem] font-semibold";
const GHOST_BTN =
  "flex min-w-0 items-center justify-center gap-2 rounded-lg px-4 text-[0.9375rem] font-semibold";

function ghostStyle(copied = false, disabled = false) {
  return {
    background: copied ? "var(--accent-50)" : "var(--surface-container-lowest)",
    color: copied ? "var(--accent-700)" : "var(--text-muted)",
    border: `1px solid ${copied ? "var(--accent-300)" : "var(--border)"}`,
    opacity: disabled ? 0.42 : 1,
    cursor: disabled ? "not-allowed" : "pointer",
  };
}

function firstName(full: string): string {
  return full.trim().split(/\s+/)[0] || full;
}

function RolePill({ role }: { role: Role }) {
  const style = ROLE_STYLE[role];
  const abbr = ROLE_ABBR[role];
  if (!style || !abbr) return null;
  return (
    <span
      className="inline-flex shrink-0 items-center rounded font-bold uppercase tracking-wider"
      style={{ fontSize: "0.75rem", padding: "0.15rem 0.4rem", background: style.bg, color: style.text }}
    >
      {abbr}
    </span>
  );
}

/** What the empty QR box says, and offers, in each state it can be empty in. */
function QrBoxBody({
  mode,
  picked,
  canHoldTheirLink,
  qrLoading,
  codeCouldHelp,
  onShowQr,
  onSwitchToOne,
  onHelpFailed,
}: {
  mode: Mode;
  picked: Recipient | null;
  canHoldTheirLink: boolean;
  qrLoading: boolean;
  codeCouldHelp: Recipient | null;
  onShowQr: () => void;
  onSwitchToOne: () => void;
  onHelpFailed: (person: Recipient) => void;
}) {
  if (mode === "group") {
    // The column earns its keep here: whoever the send could not reach is
    // exactly who a code would.
    if (codeCouldHelp) {
      return (
        <>
          <span style={HINT}>
            {firstName(codeCouldHelp.name)} has no email. A code would reach them instead.
          </span>
          <button type="button" onClick={() => onHelpFailed(codeCouldHelp)} className={MINI} style={miniStyle}>
            Make one for {firstName(codeCouldHelp.name)}
          </button>
        </>
      );
    }
    return (
      <>
        <span style={HINT}>A code is for one person.</span>
        <button type="button" onClick={onSwitchToOne} className={MINI} style={miniStyle}>
          Switch to One person
        </button>
      </>
    );
  }

  if (!picked) return <span style={HINT}>Pick someone first.</span>;
  if (!canHoldTheirLink) return <span style={HINT}>Not available for another superuser.</span>;

  return (
    <button type="button" onClick={onShowQr} disabled={qrLoading} className={MINI} style={miniStyle}>
      {qrLoading ? (
        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
      ) : (
        <QrCode className="size-4 shrink-0" strokeWidth={1.9} />
      )}
      {qrLoading ? "Preparing…" : "Show code"}
    </button>
  );
}

const HINT = { fontSize: "0.9375rem", color: "var(--text-muted)", maxWidth: "22ch" } as const;
const MINI = "flex items-center gap-2 rounded-lg px-3 py-2 text-[0.9375rem] font-semibold";
const miniStyle = {
  background: "var(--surface-container-lowest)",
  border: BORDER,
  color: "var(--primary-900)",
} as const;
