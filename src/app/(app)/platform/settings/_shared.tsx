"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SectionSaveButton } from "@/components/animated-save-button";
import { SECRET_SET_SENTINEL } from "@/lib/platform-secrets";

/* ── Form schema for the /platform/settings pages ─────────────────────
 * Listed fields are loaded into the form on mount and submitted on save.
 * NOT a security boundary — that's enforced by the `platform_settings`
 * table itself (no tenantId column, written only via /api/platform/settings).
 */
export const PLATFORM_FORM_FIELDS = [
  "googleClientId", "googleClientSecret",
  "googleServiceAccountKey", "googlePickerApiKey", "googleAppId",
  "emailProvider", "resendApiKey", "cloudflareAccountId", "cloudflareEmailApiToken",
  "smtpHost", "smtpPort", "smtpSecurity", "smtpUser", "smtpPassword",
  "emailFrom", "signupContactEmail",
  "agendaEmailDomain", "agendaEmailWebhookSecret",
  "aiProvider", "aiApiKey", "aiGatewayUseOidc", "aiModel", "aiModelLite", "aiModelDecision", "aiGatewayApiKey",
  "gcpProjectId", "gcpLocation",
  "redactionDenyList", "redactionAllowList",
  "ocrEnabled", "documentAiProcessorId", "documentAiLocation",
  "boardMinutesUrl",
  "supadataApiKey", "deepgramApiKey", "audioSttProvider", "audioSttModel",
  // Entered on /platform/billing/stripe rather than the settings tabs, but loaded
  // through the same hook — the form only round-trips fields listed here.
  "stripeSecretKey", "stripeWebhookSecret",
  "aiModelVoice", "aiModelTts", "aiVoiceName",
  "twilioAccountSid", "twilioAuthToken", "twilioFromNumber",
  "voiceBridgeUrl", "voiceBridgeSecret", "featureRequestCallsEnabled",
  "mcpServerEnabled", "mcpServerUrl", "mcpServerSecret", "mcpOAuthRedirectHosts",
  // The Review card (Pro tab). Missing from this list, they saved but loaded
  // back as "" — the switch read off while the tool was on.
  // platform-form-fields.test.ts now checks every page's keys are listed here.
  "reviewToolEnabled", "reviewGithubRepo", "reviewGithubToken",
  // Entered on /platform/rewards.
  "helpVideoRewardEnabled", "helpVideoRewardAmountCents", "helpVideoRewardThreshold",
  "helpVideoRewardMaxPerDistrict", "helpVideoRewardAnnualCapCents",
  "tremendousApiKey", "tremendousFundingSourceId", "tremendousCampaignId",
];

/* ── Hook: load/save platform settings ────────────────────────────── */
/** A setting the server reads from an environment variable because nothing is saved for it. */
export interface EnvSource {
  envVar: string;
  /** The value, or the secret sentinel for a credential. */
  value: string;
}

export function usePlatformSettings() {
  const [values, setValues] = useState<Record<string, string>>({});
  const [env, setEnv] = useState<Record<string, EnvSource>>({});
  const [snapshot, setSnapshot] = useState<Record<string, string> | null>(null);
  // Which card is writing / last failed. One flag for the whole page made every
  // card's Save button spin together; the card compares this to its own name.
  const [savingSection, setSavingSection] = useState<string | null>(null);
  const [failedSection, setFailedSection] = useState<string | null>(null);
  const [savedSection, setSavedSection] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/platform/settings")
      .then((r) => r.json())
      .then((json) => {
        const data = json.data || {};
        const initial: Record<string, string> = {};
        for (const k of PLATFORM_FORM_FIELDS) initial[k] = data[k] || "";
        setValues(initial);
        setEnv(json.env || {});
        setSnapshot({ ...initial });
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  const val = (key: string) => values[key] ?? "";
  const setVal = (key: string, v: string) =>
    setValues((prev) => ({ ...prev, [key]: v }));

  /**
   * Where the server gets this setting when the field is blank: an environment
   * variable. Undefined once a value is typed or saved, which overrides it.
   */
  const envOf = (key: string): EnvSource | undefined => (val(key) === "" ? env[key] : undefined);

  /**
   * A switch as the server reads it: the saved value, else the environment.
   * Every reader treats only "true" as on.
   */
  const isOn = (key: string) => (val(key) === "" ? env[key]?.value === "true" : val(key) === "true");

  /**
   * Flip a switch. Off saves "false", not "": a blank falls back to the
   * environment, so an env-enabled switch saved as "" stayed on.
   */
  const toggle = (key: string) => setVal(key, isOn(key) ? "false" : "true");

  const isDirty = (keys: string[]) =>
    !!snapshot && keys.some((k) => val(k) !== (snapshot[k] ?? ""));

  const handleSave = async (section: string, keys: string[]) => {
    setSavingSection(section);
    setFailedSection(null);
    setSaveError(null);
    try {
      const body: Record<string, string> = {};
      for (const k of keys) body[k] = val(k);
      const res = await fetch("/api/platform/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const json = await res.json();
        const data = json.data || {};
        setEnv(json.env || {});
        const updated: Record<string, string> = {};
        for (const k of PLATFORM_FORM_FIELDS) updated[k] = data[k] || val(k);
        setSnapshot({ ...updated });
        setSavedSection(section);
        setTimeout(() => setSavedSection(null), 2500);
      } else {
        const json = await res.json().catch(() => ({}));
        setSaveError(json.error || `Could not save (${res.status})`);
        setFailedSection(section);
      }
    } catch {
      setSaveError("Could not reach the server. Check your connection and try again.");
      setFailedSection(section);
    } finally {
      setSavingSection((cur) => (cur === section ? null : cur));
    }
  };

  return {
    val, setVal, envOf, isOn, toggle, isDirty, handleSave,
    savingSection, failedSection, savedSection, loaded, saveError,
  };
}

/* ── Sub-nav tabs shared between /platform/settings pages ─────────── */
export function SettingsTabs() {
  const pathname = usePathname();
  const tabs = [
    { href: "/platform/settings", label: "Core" },
    { href: "/platform/settings/pro", label: "AI & Integrations" },
    { href: "/platform/settings/services", label: "Services" },
    { href: "/platform/settings/help", label: "Help Content" },
  ];
  return (
    <div className="flex gap-1 mb-8 border-b" style={{ borderColor: "var(--border-light)" }}>
      {tabs.map((t) => {
        const active = pathname === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            className="px-4 py-2.5 font-medium transition-colors -mb-px"
            style={{
              fontSize: "0.9375rem",
              color: active ? "var(--primary-900)" : "var(--text-muted)",
              borderBottom: `2px solid ${active ? "var(--primary-900)" : "transparent"}`,
            }}
          >
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}

/* ── Shared UI components ─────────────────────────────────────────── */

export const EyeOpen = () => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
    <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
  </svg>
);

export const EyeOff = () => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
    <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
  </svg>
);

export function SecretInput({
  value,
  onChange,
  placeholder,
  visible,
  onToggle,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  visible: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="relative">
      <input
        type={visible ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full rounded-lg px-4 py-3 pr-12 transition-colors"
        style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
      />
      <button type="button" onClick={onToggle} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-light)" }}>
        {visible ? <EyeOff /> : <EyeOpen />}
      </button>
    </div>
  );
}

export function TextInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full rounded-lg px-4 py-3 transition-colors"
      style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
    />
  );
}

/** The reason a Save failed. The hook keeps it; a page that does not render it leaves the click looking like it did nothing. */
export function SaveErrorBanner({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="mb-4 rounded-lg px-4 py-3" style={{ background: "var(--danger-bg)", color: "var(--danger)" }}>
      Save failed: {error}
    </p>
  );
}

export function Card({
  title,
  description,
  dirty,
  saving,
  saved,
  failed = false,
  onSave,
  children,
}: {
  title: string;
  description: string;
  dirty: boolean;
  saving: boolean;
  saved: boolean;
  /** This card's last save failed (red Save button until the next attempt). */
  failed?: boolean;
  onSave: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="rounded-xl p-6 mb-6"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
    >
      <div className="flex items-center justify-between mb-1">
        <h2 className="font-semibold tracking-widest uppercase" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
          {title}
        </h2>
        <SectionSaveButton dirty={dirty} saving={saving} saved={saved} failed={failed} onClick={onSave} />
      </div>
      <p className="mb-5" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>{description}</p>
      <div className="space-y-4">{children}</div>
    </div>
  );
}

export function Field({
  label,
  hint,
  env,
  children,
}: {
  label: string;
  hint?: string;
  /** Set when the value in use comes from an environment variable (`envOf(key)`). */
  env?: EnvSource;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>{label}</label>
      {children}
      {env && <EnvNote env={env} />}
      {hint && <p className="mt-1.5" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>{hint}</p>}
    </div>
  );
}

/** "In use from the X environment variable" under a blank field. */
function EnvNote({ env }: { env: EnvSource }) {
  const secret = env.value === SECRET_SET_SENTINEL;
  return (
    <p className="mt-1.5" style={{ color: "var(--primary-700)", fontSize: "0.875rem" }}>
      In use from the <code>{env.envVar}</code> environment variable
      {secret ? "" : <>: <code className="break-all">{env.value.length > 80 ? `${env.value.slice(0, 80)}…` : env.value}</code></>}
      . A value saved here overrides it.
    </p>
  );
}

/* ── Visible-secrets state helper (used by secret inputs) ─────────── */
export function useVisibleSecrets() {
  const [visible, setVisible] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setVisible((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return { visible, toggle };
}
