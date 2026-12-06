"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { useRole } from "@/lib/role-context";
import { useSaveGuard, useUnsavedGuard } from "@/lib/use-save-guard";
import { ApiError, createApi } from "@/lib/api-client";
import { HelpTooltip } from "@/components/help-tooltip";
import DriveFolderPicker from "@/components/drive-folder-picker";
import { FadeIn } from "@/components/fade-in";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import { SectionSaveButton } from "@/components/animated-save-button";
import { Loader2 } from "lucide-react";

type TestType = "google-oauth" | "service-account";
type TestResult = { ok: boolean; message: string } | null;

interface SavedSnapshot {
  googleClientId: string;
  googleClientSecret: string;
  googleServiceAccountKey: string;
  googlePickerApiKey: string;
  googleAppId: string;
  driveRootFolderId: string;
}

function TestResultBadge({ result }: { result: TestResult }) {
  if (!result) return null;
  return (
    <span
      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-medium"
      style={{
        background: result.ok ? "var(--success-bg)" : "#fef2f2",
        color: result.ok ? "var(--success)" : "var(--danger)",
      }}
    >
      {result.ok ? "✓" : "✗"} {result.message}
    </span>
  );
}

function TestButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      className="px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-60 shrink-0"
      style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text-muted)" }}
    >
      {loading && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
      {loading ? "Testing…" : "Test connection"}
    </button>
  );
}

const EyeOpen = () => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
    <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
  </svg>
);

const EyeOff = () => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
    <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
  </svg>
);

export default function GoogleIntegrationPage() {
  const { role, tenantSlug, isMultiTenant } = useRole();
  const isPlatformAdmin = role === "PLATFORM_ADMIN";
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  // Memoized so effects can depend on it honestly: an unmemoized
  // createApi() returns a new object every render, which is why the load
  // effect below had to omit it and claim to run only on mount.
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);
  const [googleClientId, setGoogleClientId] = useState("");
  const [googleClientSecret, setGoogleClientSecret] = useState("");
  const [googleServiceAccountKey, setGoogleServiceAccountKey] = useState("");
  const [googlePickerApiKey, setGooglePickerApiKey] = useState("");
  const [googleAppId, setGoogleAppId] = useState("");
  const [driveRootFolderId, setDriveRootFolderId] = useState("");

  const [savedSnapshot, setSavedSnapshot] = useState<SavedSnapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingSection, setSavingSection] = useState<string | null>(null);
  const [failedSection, setFailedSection] = useState<string | null>(null);
  // Tell the settings modal whether a save is running / failed, and whether edits
  // are still waiting for a Save button, so closing does not discard them silently.
  const guard = useSaveGuard();
  const [savedSection, setSavedSection] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Set only when the refusal is one a paid plan would lift.
  const [saveUpgradeUrl, setSaveUpgradeUrl] = useState<string | null>(null);

  const [testResults, setTestResults] = useState<Record<TestType, TestResult>>({
    "google-oauth": null,
    "service-account": null,
  });
  const [testing, setTesting] = useState<Record<TestType, boolean>>({
    "google-oauth": false,
    "service-account": false,
  });

  const [visibleSecrets, setVisibleSecrets] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  // The panel paints as one thing or not at all: the header used to arrive
  // ahead of the content and sit above a loading line, so a cold open read as
  // three separate paints. The gate also holds the mark once it appears, so a
  // load that lands a moment later cannot flash it. See settings-panel-loading.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(loaded);

  const toggleSecret = (key: string) =>
    setVisibleSecrets((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  useEffect(() => {
    // Most fields here (OAuth, service account, picker) are
    // platform-level — read them from /api/platform/settings. Only
    // driveRootFolderId is tenant-scoped.
    Promise.all([
      fetch("/api/platform/settings").then((r) => (r.ok ? r.json() : { data: {} })),
      api.settings.get().catch(() => ({})),
    ]).then(([platform, tenant]: [{ data?: Record<string, string> }, Record<string, string>]) => {
      const p = platform.data ?? {};
      const snap: SavedSnapshot = {
        googleClientId: p.googleClientId || "",
        googleClientSecret: p.googleClientSecret || "",
        googleServiceAccountKey: p.googleServiceAccountKey || "",
        googlePickerApiKey: p.googlePickerApiKey || "",
        googleAppId: p.googleAppId || "",
        driveRootFolderId: tenant.driveRootFolderId || "",
      };
      setGoogleClientId(snap.googleClientId);
      setGoogleClientSecret(snap.googleClientSecret);
      setGoogleServiceAccountKey(snap.googleServiceAccountKey);
      setGooglePickerApiKey(snap.googlePickerApiKey);
      setGoogleAppId(snap.googleAppId);
      setDriveRootFolderId(snap.driveRootFolderId);
      setSavedSnapshot(snap);
      setLoaded(true);
    }).catch(() => setLoaded(true));
  }, [api]);

  // Dirty checks per section. The Drive Root Folder card has none of its own —
  // DriveFolderPicker saves and verifies a pick or manual entry itself.
  const s = savedSnapshot;
  const oauthDirty = !!s && (googleClientId !== s.googleClientId || googleClientSecret !== s.googleClientSecret);
  const driveDirty = !!s && (googleServiceAccountKey !== s.googleServiceAccountKey || googlePickerApiKey !== s.googlePickerApiKey || googleAppId !== s.googleAppId);
  useUnsavedGuard(oauthDirty || driveDirty);

  if (role !== "SUPERUSER" && role !== "PLATFORM_ADMIN") {
    return (
      <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
        <p style={{ color: "var(--text-muted)", fontSize: "1.125rem" }}>
          Access denied. Only administrators can view settings.
        </p>
        <Link href={`${prefix}/dashboard`} className="mt-2 inline-block" style={{ color: "var(--primary-500)", fontSize: "1rem" }}>
          &larr; Back to Meetings
        </Link>
      </div>
    );
  }

  const handleTest = async (type: TestType) => {
    setTesting((prev) => ({ ...prev, [type]: true }));
    setTestResults((prev) => ({ ...prev, [type]: null }));
    try {
      const res = await fetch(`${prefix}/api/admin/settings/test/${type}`);
      const json = await res.json();
      const result: TestResult = res.ok ? json : { ok: false, message: json.error || `HTTP ${res.status}` };
      setTestResults((prev) => ({ ...prev, [type]: result }));
      setTimeout(() => setTestResults((prev) => ({ ...prev, [type]: null })), 10_000);
    } catch {
      setTestResults((prev) => ({ ...prev, [type]: { ok: false, message: "Network error" } }));
    } finally {
      setTesting((prev) => ({ ...prev, [type]: false }));
    }
  };

  const handleSave = async (section: string) => {
    setSaving(true);
    setSavingSection(section);
    setFailedSection(null);
    setSaveError(null);
    guard.saving();
    try {
      // OAuth, service account, and picker keys are platform-level and
      // only editable by a platform admin. Superusers only manage the tenant's
      // Drive root folder, so skip the platform PUT (it 403s for them) and go
      // straight to the tenant settings update.
      if (isPlatformAdmin) {
        const platformRes = await fetch("/api/platform/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            googleClientId,
            googleClientSecret,
            googleServiceAccountKey,
            googlePickerApiKey,
            googleAppId,
          }),
        });
        if (!platformRes.ok) throw new Error(`Platform save failed: HTTP ${platformRes.status}`);
      }
      await api.settings.update({ driveRootFolderId });
      setSavedSnapshot({
        googleClientId,
        googleClientSecret,
        googleServiceAccountKey,
        googlePickerApiKey,
        googleAppId,
        driveRootFolderId,
      });
      setSavedSection(section);
      guard.saved();
      setTimeout(() => setSavedSection(null), 2500);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Save failed";
      setSaveError(`Save failed: ${message}`);
      setFailedSection(section);
      guard.failed(message);
      // Connecting a Drive is refused on the Free plan. That refusal is worth a
      // route out rather than a dead end — it is the one save failure here the
      // district can resolve themselves.
      setSaveUpgradeUrl(err instanceof ApiError ? (err.upgradeUrl ?? null) : null);
    } finally {
      setSaving(false);
      setSavingSection(null);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
      {!loadPending && (
        <FadeIn y={-8} className="mb-8">
          <h1
            className="font-semibold tracking-tight mt-1 heading-accent"
            style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
          >
            Google Integration
          </h1>
          <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
            API keys and credentials for Google services.
          </p>
        </FadeIn>
      )}

      {loadPending ? (
        <SettingsPanelLoading visible={loaderVisible} />
      ) : (
      <>

      {saveError && (
        <div
          className="rounded-xl p-4 mb-6 flex items-start justify-between gap-4"
          style={{ background: "#fef2f2", border: "1px solid var(--danger)", color: "var(--danger)" }}
        >
          <span style={{ fontSize: "0.9375rem" }}>
            {saveError}
            {saveUpgradeUrl && (
              <>
                {" "}
                <Link href={saveUpgradeUrl} className="font-medium underline">
                  See plans
                </Link>
              </>
            )}
          </span>
          <button
            type="button"
            onClick={() => {
              setSaveError(null);
              setSaveUpgradeUrl(null);
            }}
            aria-label="Dismiss"
            style={{ color: "var(--danger)", fontSize: "1rem", lineHeight: 1 }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Platform-level Google credentials (OAuth, service account, API keys) are
          managed centrally by the platform administrator — superusers only set
          their district's Drive root folder here. */}
      {!isPlatformAdmin && (
        <div
          className="rounded-xl p-5 mb-6"
          style={{ background: "var(--surface-warm)", border: "1px solid var(--border-light)" }}
        >
          <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Google OAuth, service account, and API keys are configured by the platform administrator.
            Uploads already go to private hosted storage. Connecting a Drive
            folder below is optional and does not move files or change new
            uploads until you choose to.
          </p>
        </div>
      )}

      {/* Google OAuth — platform-managed (platform admin only) */}
      {isPlatformAdmin && (
        <FadeIn delay={0.08}
        data-tour="settings-google-oauth"
          className="rounded-xl p-6 mb-6"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
          <div className="flex items-center justify-between mb-5">
            <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
              Google OAuth
              <HelpTooltip text="Enables Google sign-in. Create OAuth 2.0 credentials in Google Cloud Console under APIs & Services → Credentials." />
            </h2>
            <div className="flex items-center gap-2">
              <TestResultBadge result={testResults["google-oauth"]} />
              <TestButton loading={testing["google-oauth"]} onClick={() => handleTest("google-oauth")} />
              <SectionSaveButton dirty={oauthDirty} saving={saving && savingSection === "oauth"} saved={savedSection === "oauth"} failed={failedSection === "oauth"} onClick={() => handleSave("oauth")} />
            </div>
          </div>
          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Client ID
                  <HelpTooltip text="Ends in .apps.googleusercontent.com. Found under your OAuth 2.0 client in GCP Credentials." />
                </label>
                <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary-600)", fontSize: "0.8125rem" }}>GCP Credentials →</a>
              </div>
              <input
                type="text"
                value={googleClientId}
                onChange={(e) => setGoogleClientId(e.target.value)}
                placeholder="e.g., 123456789-abc.apps.googleusercontent.com"
                className="w-full rounded-lg px-4 py-3 transition-colors"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Client Secret
                  <HelpTooltip text="The secret paired with the Client ID. Never expose this publicly." />
                </label>
                <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary-600)", fontSize: "0.8125rem" }}>GCP Credentials →</a>
              </div>
              <div className="relative">
                <input
                  type={visibleSecrets.has("googleClientSecret") ? "text" : "password"}
                  value={googleClientSecret}
                  onChange={(e) => setGoogleClientSecret(e.target.value)}
                  placeholder="OAuth client secret"
                  className="w-full rounded-lg px-4 py-3 pr-12 transition-colors"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
                />
                <button type="button" onClick={() => toggleSecret("googleClientSecret")} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-light)" }}>
                  {visibleSecrets.has("googleClientSecret") ? <EyeOff /> : <EyeOpen />}
                </button>
              </div>
            </div>
          </div>
        </FadeIn>
      )}

      {/* Google Drive & Picker — platform-managed (platform admin only) */}
      {isPlatformAdmin && (
        <FadeIn delay={0.16}
        data-tour="settings-google-picker"
          className="rounded-xl p-6 mb-6"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
          <div className="flex items-center justify-between mb-5">
            <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
              Google Drive &amp; Picker
              <HelpTooltip text="Service account credentials for server-side Drive access; browser API key and app ID for the Drive file picker." />
            </h2>
            <div className="flex items-center gap-2">
              <TestResultBadge result={testResults["service-account"]} />
              <TestButton loading={testing["service-account"]} onClick={() => handleTest("service-account")} />
              <SectionSaveButton dirty={driveDirty} saving={saving && savingSection === "drive"} saved={savedSection === "drive"} failed={failedSection === "drive"} onClick={() => handleSave("drive")} />
            </div>
          </div>
          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Service Account Key (JSON)
                  <HelpTooltip text="Full JSON key file for the service account. Also used for Vertex AI. The service account must have Drive access to the root folder." />
                </label>
                <a href="https://console.cloud.google.com/iam-admin/serviceaccounts" target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary-600)", fontSize: "0.8125rem" }}>Service Accounts →</a>
              </div>
              <div className="relative">
                <textarea
                  value={googleServiceAccountKey}
                  onChange={(e) => setGoogleServiceAccountKey(e.target.value)}
                  placeholder='{"type":"service_account","project_id":"...","private_key":"...",...}'
                  rows={visibleSecrets.has("googleServiceAccountKey") ? 8 : 3}
                  className="w-full rounded-lg px-4 py-3 pr-12 transition-colors resize-y font-mono"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: visibleSecrets.has("googleServiceAccountKey") ? "var(--text)" : "transparent", textShadow: visibleSecrets.has("googleServiceAccountKey") ? "none" : "0 0 8px var(--text)", fontSize: "0.875rem" }}
                />
                <button type="button" onClick={() => toggleSecret("googleServiceAccountKey")} className="absolute right-3 top-3" style={{ color: "var(--text-light)" }}>
                  {visibleSecrets.has("googleServiceAccountKey") ? <EyeOff /> : <EyeOpen />}
                </button>
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Picker API Key
                  <HelpTooltip text="Browser-restricted API key used to initialize the Google Drive Picker in the browser. Restrict it to the Drive Picker API in GCP." />
                </label>
                <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary-600)", fontSize: "0.8125rem" }}>GCP Credentials →</a>
              </div>
              <div className="relative">
                <input
                  type={visibleSecrets.has("googlePickerApiKey") ? "text" : "password"}
                  value={googlePickerApiKey}
                  onChange={(e) => setGooglePickerApiKey(e.target.value)}
                  placeholder="Browser-restricted API key for Google Picker"
                  className="w-full rounded-lg px-4 py-3 pr-12 transition-colors"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
                />
                <button type="button" onClick={() => toggleSecret("googlePickerApiKey")} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-light)" }}>
                  {visibleSecrets.has("googlePickerApiKey") ? <EyeOff /> : <EyeOpen />}
                </button>
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Google App ID
                  <HelpTooltip text="Numeric project ID from the GCP Dashboard — required by the Drive Picker to show your app's branding." />
                </label>
                <a href="https://console.cloud.google.com/home/dashboard" target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary-600)", fontSize: "0.8125rem" }}>GCP Dashboard →</a>
              </div>
              <input
                type="text"
                value={googleAppId}
                onChange={(e) => setGoogleAppId(e.target.value)}
                placeholder="Numeric Google Cloud project ID"
                className="w-full rounded-lg px-4 py-3 transition-colors"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
              />
            </div>
          </div>
        </FadeIn>
      )}

      {/* Google Drive Root Folder — in multi-tenant mode this lives on the
          Settings page (Google Drive section) to keep tenant settings in
          one place. Only render here for single-tenant deployments and for
          platform admins (who may edit any tenant's root). */}
      {(!isMultiTenant || role === "PLATFORM_ADMIN") && (
      <FadeIn delay={0.24}
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
            Drive Root Folder (optional)
            <HelpTooltip text="Optional records destination. Connecting this folder does not move hosted files or change new uploads until you choose to. The service account must have Editor access." />
          </h2>
        </div>
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              Root Folder
              <HelpTooltip text="Pick the folder straight from Google Drive, or enter its ID or URL by hand. Saving and testing write access happen automatically." />
            </label>
            <a href="https://drive.google.com" target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary-600)", fontSize: "0.8125rem" }}>Google Drive →</a>
          </div>
            <DriveFolderPicker
            value={driveRootFolderId}
            onChange={setDriveRootFolderId}
            onSaved={(folderId) => {
              setSavedSnapshot((prev) => (prev ? { ...prev, driveRootFolderId: folderId } : prev));
            }}
            tenantSlug={tenantSlug}
          />
        </div>
      </FadeIn>
      )}
      </>
      )}
    </div>
  );
}
