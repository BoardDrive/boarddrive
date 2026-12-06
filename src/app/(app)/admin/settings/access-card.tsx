"use client";

import { useRole } from "@/lib/role-context";
import { FadeIn } from "@/components/fade-in";
import {
  MAGIC_LINK_LIFETIME_SETTING_KEY,
  MAGIC_LINK_LIFETIME_CHOICES,
  DEFAULT_MAGIC_LINK_LIFETIME_HOURS,
  parseMagicLinkLifetimeHours,
} from "@/lib/magic-link-lifetime";
import { AutosaveCue, TileSaveButton, renderToolRow } from "./settings-shared";
import { useOwnedSettings } from "./use-owned-settings";

const LIFETIME_KEY = MAGIC_LINK_LIFETIME_SETTING_KEY;

function derive(data: Record<string, string> | null) {
  const d = data ?? {};
  return {
    magicLinkInvitesEnabled: d.magicLinkInvitesEnabled !== "false",
    magicLinkLifetimeHours: parseMagicLinkLifetimeHours(d[LIFETIME_KEY]),
    // Opt-in, unlike the invites above: this puts a public button on the login
    // page, so unset reads as OFF.
    selfServiceMagicLinkEnabled: d.selfServiceMagicLinkEnabled === "true",
  };
}

function GoogleGIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
    </svg>
  );
}

/** Miniature login card: Google only, or Google + email sign-in link. */
function LoginPageSketch({ variant }: { variant: "google" | "both" }) {
  return (
    <div
      aria-hidden="true"
      className="rounded-md px-3 py-4 space-y-2"
      style={{ background: "var(--surface)", border: "1px solid var(--border-light)", minHeight: "5.5rem" }}
    >
      <div
        className="flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 font-medium"
        style={{ background: "#000", color: "#fff", fontSize: "0.6875rem" }}
      >
        <GoogleGIcon className="w-3.5 h-3.5 shrink-0" />
        Sign in with Google
      </div>
      {variant === "both" && (
        <div
          className="flex items-center justify-center rounded-lg px-3 py-2.5 font-medium"
          style={{
            border: "1px solid var(--border)",
            color: "var(--text)",
            fontSize: "0.6875rem",
            background: "var(--card)",
          }}
        >
          Email me a sign-in link
        </div>
      )}
    </div>
  );
}

const LOGIN_OPTIONS: {
  value: boolean;
  label: string;
  description: string;
  sketch: "google" | "both";
  recommended?: boolean;
}[] = [
  {
    value: false,
    label: "Google only",
    recommended: true,
    description: "The login page shows Sign in with Google. Admins can still email a sign-in link from Users when Magic-Link Email Logins are on.",
    sketch: "google",
  },
  {
    value: true,
    label: "Google and magic links",
    description:
      "Adds a button on the login page so a user can request their own sign-in link by email. Only works for addresses already added as users.",
    sketch: "both",
  },
];

/**
 * The Access tile in Settings: how people get signed in without a password.
 * It lived in Meeting Tools under "Integrations & Access" until file uploads
 * moved out and left only these. Owns its three keys and saves only them.
 */
export default function AccessCard({
  initialSettings,
  delay = 0.36,
}: {
  initialSettings: Record<string, string> | null;
  delay?: number;
}) {
  const { plan } = useRole();
  const { value: v, commit, save, saving, status, error } = useOwnedSettings(initialSettings, derive);

  const body = (next: typeof v) => ({
    magicLinkInvitesEnabled: String(next.magicLinkInvitesEnabled),
    [LIFETIME_KEY]: String(next.magicLinkLifetimeHours),
    selfServiceMagicLinkEnabled: String(next.selfServiceMagicLinkEnabled),
  });
  // Shows the change at once, undoes it if the write fails.
  const update = (patch: Partial<typeof v>) => commit({ ...v, ...patch }, body);

  return (
    <FadeIn
      delay={delay}
      data-tour="settings-tools-integrations"
      className="rounded-xl p-6 mb-6"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
    >
      <div className="flex items-center justify-between mb-5">
        <h2
          className="font-semibold tracking-widest uppercase flex items-center gap-2"
          style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
        >
          Access
        </h2>
        <div className="flex items-center">
          <AutosaveCue status={status} />
          <TileSaveButton onSave={() => save(body(v))} />
        </div>
      </div>
      {error && (
        <p role="alert" className="mb-4" style={{ fontSize: "0.875rem", color: "var(--danger)" }}>
          {error}
        </p>
      )}
      <div className="space-y-5">
        <div data-setting="selfServiceMagicLinkEnabled">
          <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Sign-In
          </div>
          <div
            role="radiogroup"
            aria-label="Sign-In"
            className="grid gap-4 sm:grid-cols-2"
          >
            {LOGIN_OPTIONS.map((opt) => {
              const selected = v.selfServiceMagicLinkEnabled === opt.value;
              return (
                <label
                  key={String(opt.value)}
                  className="block cursor-pointer rounded-lg p-4 transition-colors"
                  style={{
                    border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                    background: selected ? "var(--primary-50)" : "var(--card)",
                  }}
                >
                  <div className="flex items-center gap-2 mb-3 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                    <input
                      type="radio"
                      name="selfServiceMagicLinkEnabled"
                      value={String(opt.value)}
                      checked={selected}
                      disabled={saving}
                      onChange={() => update({ selfServiceMagicLinkEnabled: opt.value })}
                    />
                    {opt.label}
                    {opt.recommended ? (
                      <span className="font-normal" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                        (recommended)
                      </span>
                    ) : null}
                  </div>
                  <LoginPageSketch variant={opt.sketch} />
                  <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                    {opt.description}
                  </p>
                </label>
              );
            })}
          </div>
        </div>

        <div className="space-y-3 pt-1" style={{ borderTop: "1px solid var(--border-light)" }}>
          {renderToolRow(
            {
              label: "Magic-Link Email Logins",
              description: "Email a one-click sign-in link to a user.",
              key: "magicLinkInvitesEnabled",
              value: v.magicLinkInvitesEnabled,
            },
            plan,
            (_key, next) => update({ magicLinkInvitesEnabled: next }),
            { busy: saving },
          )}
          {v.magicLinkInvitesEnabled && (
            <div className="ml-[3.75rem]" id={LIFETIME_KEY} data-setting={LIFETIME_KEY}>
              <label
                className="block font-medium mb-1.5"
                style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}
                htmlFor="magic-link-lifetime"
              >
                Sign-in links stay valid for
              </label>
              <select
                id="magic-link-lifetime"
                value={String(v.magicLinkLifetimeHours)}
                disabled={saving}
                onChange={(e) => update({ magicLinkLifetimeHours: parseMagicLinkLifetimeHours(e.target.value) })}
                className="rounded-lg px-3 py-2"
                style={{
                  border: "1px solid var(--border)",
                  background: "var(--card)",
                  color: "var(--text)",
                  fontSize: "0.9375rem",
                  minWidth: "16rem",
                }}
              >
                {MAGIC_LINK_LIFETIME_CHOICES.map((hours) => (
                  <option key={hours} value={String(hours)}>
                    {hours} hours{hours === DEFAULT_MAGIC_LINK_LIFETIME_HOURS ? " (default)" : ""}
                  </option>
                ))}
              </select>
              <p className="mt-1.5" style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
                A link cannot be cancelled once sent, so this is also how long it stays usable if it
                is forwarded or left in an open inbox. Longer suits districts that send links days
                before a meeting.
              </p>
            </div>
          )}
        </div>
      </div>
    </FadeIn>
  );
}
