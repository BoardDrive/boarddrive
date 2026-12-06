"use client";

import { useEffect, useMemo, useState } from "react";
import { Gift, Loader2 } from "lucide-react";
import { createApi, type HelpRewardParticipants } from "@/lib/api-client";
import { useRole } from "@/lib/role-context";

/**
 * Settings → Users: which of the district's superusers may earn help-video
 * gift cards (src/lib/help/rewards.ts). Renders nothing unless the platform
 * has the program switched on and the viewer is a superuser — the route
 * refuses everyone else anyway.
 *
 * The limit is the platform's, and someone who earned a card this year keeps
 * their place until January 1 even if unticked, so a district cannot cycle
 * more people through than the limit allows.
 */
export function HelpRewardParticipantsSection() {
  const { role, tenantSlug } = useRole();
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);
  const [data, setData] = useState<HelpRewardParticipants | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const allowed = role === "SUPERUSER" || role === "PLATFORM_ADMIN";

  useEffect(() => {
    if (!allowed) return;
    api.helpRewardParticipants
      .get()
      .then((d) => {
        setData(d);
        setSelected(d.participants);
      })
      .catch(() => {});
  }, [api, allowed]);

  if (!allowed || !data?.enabled) return null;

  const holders = new Set(data.slotHolders);
  // Places taken: everyone ticked, plus anyone holding a place from a card this year.
  const used = new Set([...selected, ...data.slotHolders]).size;
  const dirty =
    selected.length !== data.participants.length ||
    selected.some((id) => !data.participants.includes(id));

  const toggle = (id: string) => {
    setMessage(null);
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await api.helpRewardParticipants.set(selected);
      setData({ ...data, participants: selected });
      setMessage({ kind: "ok", text: "Saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Could not save." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className="mt-10 rounded-xl p-6"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)" }}
    >
      <div className="flex items-center gap-2">
        <Gift className="w-4 h-4" strokeWidth={1.75} style={{ color: "var(--primary-700)" }} />
        <h2 className="font-semibold" style={{ color: "var(--text)", fontSize: "1.0625rem" }}>
          Help video gift cards
        </h2>
      </div>
      <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
        Choose up to {data.max} superusers. Each earns a ${(data.amountCents / 100).toFixed(0)} gift
        card for every {data.threshold}{" "}help videos they watch to the end. Check that this fits your
        district&apos;s gift policy first.
      </p>

      {data.candidates.length === 0 ? (
        <p className="mt-4" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          This district has no superusers to choose from.
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {data.candidates.map((c) => {
            const checked = selected.includes(c.id);
            const full = !checked && !holders.has(c.id) && used >= data.max;
            return (
              <li key={c.id}>
                <label className="flex items-start gap-3" style={{ opacity: full ? 0.55 : 1 }}>
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={checked}
                    disabled={full}
                    onChange={() => toggle(c.id)}
                  />
                  <span>
                    <span style={{ color: "var(--text)", fontSize: "0.9375rem" }}>{c.name}</span>
                    <span className="block" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                      {c.email}
                      {holders.has(c.id) && !checked && " · earned a card this year, keeps a place until January 1"}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-4 flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={!dirty || saving}
          className="px-4 py-2 rounded-lg font-medium"
          style={{
            background: "var(--primary-900)",
            color: "white",
            fontSize: "0.875rem",
            opacity: !dirty || saving ? 0.6 : 1,
          }}
        >
          {saving && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
          {saving ? "Saving…" : "Save"}
        </button>
        <span style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
          {used} of {data.max} places used
        </span>
        {message && (
          <span
            style={{
              color: message.kind === "error" ? "var(--danger)" : "var(--text-muted)",
              fontSize: "0.875rem",
            }}
          >
            {message.text}
          </span>
        )}
      </div>
    </section>
  );
}
