"use client";

import { useEffect, useMemo, useState } from "react";
import { parseEmailAllowlist } from "@/lib/feature-allowlist";
import { PHONE_BRIEFING_ROLES } from "@/lib/permissions";

const ROLE_LABEL: Record<string, string> = {
  SUPERUSER: "Superuser",
  ADMIN: "Admin",
  STAFF: "Staff",
  BOARD_PRESIDENT: "Board President",
  BOARD_MEMBER: "Board Member",
};

interface Person {
  email: string;
  name: string;
  role: string;
}

/**
 * Who sees a per-person beta — a picker over a stored allowlist. Phone
 * briefings ("Call me", `aiPhoneBriefingEmails`) by default; "Ask this
 * document" (`aiDocumentChatEmails`) passes its own roles and wording.
 *
 * The stored value keeps the shared allowlist semantics (feature-allowlist.ts):
 * blank means everyone eligible. So "Only people I choose" with nobody ticked
 * is not saved — writing a blank list would silently mean the opposite of what
 * the screen shows. It stays unsaved, with a note, until someone is ticked.
 */
export default function PhoneBriefingAudience({
  prefix,
  value,
  onChange,
  roles = PHONE_BRIEFING_ROLES,
  title = "Who sees Phone Briefing",
  everyoneLabel = "All board members and admins",
  featureName = "Phone Briefing",
  name = "phone-briefing-audience",
}: {
  prefix: string;
  value: string;
  onChange: (next: string) => void;
  /** Roles the feature's route accepts; only they are offered. */
  roles?: readonly string[];
  title?: string;
  everyoneLabel?: string;
  /** How the warning names the feature. */
  featureName?: string;
  /** Radio group name, unique per picker on the page. */
  name?: string;
}) {
  const eligibleKey = roles.join(",");
  const saved = useMemo(() => parseEmailAllowlist(value), [value]);
  const [mode, setMode] = useState<"everyone" | "chosen">(saved.length ? "chosen" : "everyone");
  const [picked, setPicked] = useState<Set<string>>(new Set(saved));
  const [people, setPeople] = useState<Person[] | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`${prefix}/api/admin/users`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((json: { data?: Person[] }) => {
        if (cancelled) return;
        setPeople(
          (json.data ?? [])
            .filter((p) => eligibleKey.split(",").includes(p.role))
            .map((p) => ({ ...p, email: p.email.toLowerCase() }))
        );
      })
      .catch(() => !cancelled && setLoadError(true));
    return () => {
      cancelled = true;
    };
  }, [prefix, eligibleKey]);

  function commit(nextMode: "everyone" | "chosen", nextPicked: Set<string>) {
    setMode(nextMode);
    setPicked(nextPicked);
    if (nextMode === "everyone") onChange("");
    else if (nextPicked.size > 0) onChange([...nextPicked].sort().join(", "));
  }

  const radioStyle = { accentColor: "var(--primary-600)" };

  return (
    <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--border-light)" }}>
      <p className="font-medium mb-2" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
        {title}
      </p>
      <div className="space-y-2">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="radio"
            name={name}
            checked={mode === "everyone"}
            onChange={() => commit("everyone", picked)}
            style={radioStyle}
          />
          <span style={{ fontSize: "0.9375rem", color: "var(--text)" }}>
            {everyoneLabel}
          </span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="radio"
            name={name}
            checked={mode === "chosen"}
            onChange={() => commit("chosen", picked)}
            style={radioStyle}
          />
          <span style={{ fontSize: "0.9375rem", color: "var(--text)" }}>Only people I choose</span>
        </label>
      </div>

      {mode === "chosen" && (
        <div className="mt-3 ml-6">
          {loadError && (
            <p style={{ fontSize: "0.8125rem", color: "var(--danger)" }}>
              Could not load your users. Reload the page to try again.
            </p>
          )}
          {!people && !loadError && (
            <p style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>Loading users…</p>
          )}
          {people && (
            <ul className="space-y-1.5 max-h-64 overflow-y-auto">
              {people.map((p) => (
                <li key={p.email}>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={picked.has(p.email)}
                      onChange={(e) => {
                        const next = new Set(picked);
                        if (e.target.checked) next.add(p.email);
                        else next.delete(p.email);
                        commit("chosen", next);
                      }}
                      style={radioStyle}
                    />
                    <span style={{ fontSize: "0.9375rem", color: "var(--text)" }}>{p.name}</span>
                    <span style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
                      {ROLE_LABEL[p.role] ?? p.role}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {picked.size === 0 && people && (
            <p className="mt-2" style={{ fontSize: "0.8125rem", color: "var(--warning)" }}>
              Tick at least one person. Until you do, this setting is not saved and everyone
              eligible still sees {featureName}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
