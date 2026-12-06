"use client";

import { useState, useEffect } from "react";
import { useRole } from "@/lib/role-context";
import { useSaveGuard, useUnsavedGuard } from "@/lib/use-save-guard";
import { AI_PROVIDER_DEFAULTS, type AIProvider } from "@/ee/client";
import { HelpTooltip } from "@/components/help-tooltip";
import { FadeIn } from "@/components/fade-in";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import { SectionSaveButton } from "@/components/animated-save-button";
import { Loader2 } from "lucide-react";

// One provider by design — every model call runs through the Vercel AI Gateway,
// the only path that requests zero data retention. See src/ee/ai/openai-compat.ts.
const PROVIDERS: { value: AIProvider; label: string; defaultModel: string; defaultModelLite: string }[] = [
  { value: "vercel", label: "Vercel AI Gateway", defaultModel: AI_PROVIDER_DEFAULTS.vercel.model, defaultModelLite: AI_PROVIDER_DEFAULTS.vercel.modelLite },
];

const API_KEY_LINKS: Partial<Record<AIProvider, { label: string; url: string }>> = {
  vercel: { label: "Vercel AI Gateway →", url: "https://vercel.com/docs/ai-gateway" },
};

interface SavedSnapshot {
  provider: AIProvider;
  aiApiKey: string;
  aiModel: string;
  aiModelLite: string;
  boardMinutesUrl: string;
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

export default function AISettingsPage() {
  const { role, tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const [provider, setProvider] = useState<AIProvider>("vercel");
  const [aiApiKey, setAiApiKey] = useState("");
  const [aiModel, setAiModel] = useState("");
  const [aiModelLite, setAiModelLite] = useState("");
  const [boardMinutesUrl, setBoardMinutesUrl] = useState("");
  // Per-provider model overrides — preserves values when switching providers
  const [showApiKey, setShowApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  // Which section's Save is in flight / failed, so only that button reacts.
  const [savingSection, setSavingSection] = useState<string | null>(null);
  // Tell the settings modal whether a save is running / failed, and whether edits
  // are still waiting for a Save button, so closing does not discard them silently.
  const guard = useSaveGuard();
  const [saveError, setSaveError] = useState<{ section: string; message: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  // The panel paints as one thing or not at all: the header used to arrive
  // ahead of the content and sit above a loading line, so a cold open read as
  // three separate paints. The gate also holds the mark once it appears, so a
  // load that lands a moment later cannot flash it. See settings-panel-loading.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(loaded);
  const [savedSnapshot, setSavedSnapshot] = useState<SavedSnapshot | null>(null);
  const [savedSection, setSavedSection] = useState<string | null>(null);
  const [testStatus, setTestStatus] = useState<null | "testing" | "success" | "error">(null);
  const [testMessage, setTestMessage] = useState("");

  useEffect(() => {
    // Every field on this page is a platform-level setting — read/write via
    // /api/platform/settings (PLATFORM_ADMIN only) so the values land in
    // platform_settings, not in the tenant's settings table.
    fetch("/api/platform/settings")
      .then((r) => (r.ok ? r.json() : { data: {} }))
      .then(({ data = {} }: { data?: Record<string, string> }) => {
        const snap: SavedSnapshot = {
          provider: "vercel",
          aiApiKey: data.aiApiKey || "",
          aiModel: data.aiModel || "",
          aiModelLite: data.aiModelLite || "",
          boardMinutesUrl: data.boardMinutesUrl || "",
        };
        setProvider(snap.provider);
        setAiApiKey(snap.aiApiKey);
        setAiModel(snap.aiModel);
        setAiModelLite(snap.aiModelLite);
        setBoardMinutesUrl(snap.boardMinutesUrl);
        setSavedSnapshot(snap);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  const currentProvider = PROVIDERS.find((p) => p.value === provider)!;

  // Dirty checks per section
  const s = savedSnapshot;
  const credentialsDirty = !!s && aiApiKey !== s.aiApiKey;
  const modelsDirty = !!s && (aiModel !== s.aiModel || aiModelLite !== s.aiModelLite);
  const workerDirty = !!s && boardMinutesUrl !== s.boardMinutesUrl;
  useUnsavedGuard(credentialsDirty || modelsDirty || workerDirty);

  const handleTest = async () => {
    setTestStatus("testing");
    setTestMessage("");
    try {
      const res = await fetch(`${prefix}/api/admin/settings/test/ai`);
      const { ok, message } = await res.json();
      setTestStatus(ok ? "success" : "error");
      setTestMessage(message);
    } catch {
      setTestStatus("error");
      setTestMessage("Request failed — check your network.");
    }
    setTimeout(() => { setTestStatus(null); setTestMessage(""); }, 10_000);
  };

  const handleSave = async (section: string) => {
    setSaving(true);
    setSavingSection(section);
    setSaveError(null);
    guard.saving();
    try {
      const res = await fetch("/api/platform/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          aiProvider: provider,
          aiApiKey,
          aiModel,
          aiModelLite,
          boardMinutesUrl,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || `Save failed (HTTP ${res.status})`);
      }
      setSavedSnapshot({ provider, aiApiKey, aiModel, aiModelLite, boardMinutesUrl });
      setSavedSection(section);
      guard.saved();
      setTimeout(() => setSavedSection(null), 2500);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Save failed";
      setSaveError({ section, message });
      guard.failed(message);
    } finally {
      setSaving(false);
      setSavingSection(null);
    }
  };

  // Every field on this page is a platform-level setting managed centrally.
  // Only platform admins may view or edit it — superusers are directed to
  // their BoardDrive administrator.
  if (role !== "PLATFORM_ADMIN") {
    return (
      <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
        <FadeIn y={-8} className="mb-8">
          <h1
            className="font-semibold tracking-tight mt-1 heading-accent"
            style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
          >
            AI Settings
          </h1>
        </FadeIn>
        <div
          className="rounded-xl p-6"
          style={{ background: "var(--surface-warm)", border: "1px solid var(--border-light)" }}
        >
          <p style={{ color: "var(--text)", fontSize: "1rem", marginBottom: "0.75rem" }}>
            AI provider, models, and worker settings are managed by the platform administrator.
          </p>
          <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            If you need to change how AI features work for your district, contact your BoardDrive administrator.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
      {!loadPending && (
        <FadeIn y={-8} className="mb-8">
          <h1
            className="font-semibold tracking-tight mt-1 heading-accent flex items-center gap-3"
            style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
          >
            AI Settings
          </h1>
          <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
            Choose your AI provider for generating summaries, scripts, and writing assistance.
          </p>
        </FadeIn>
      )}

      {loadPending ? (
        <SettingsPanelLoading visible={loaderVisible} />
      ) : (
      <>

      {saveError && (
        <div
          role="alert"
          className="rounded-xl p-4 mb-6"
          style={{ background: "#fef2f2", border: "1px solid var(--danger)", color: "var(--danger)", fontSize: "0.9375rem" }}
        >
          Save failed: {saveError.message}
        </div>
      )}

      {/* Provider Selection */}
      <FadeIn delay={0.08}
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
            Provider
            <HelpTooltip text="All AI features — minutes, summaries, writing assistance, and agenda generation — run through the Vercel AI Gateway. The provider is fixed so that the zero-data-retention request sent with every call cannot be turned off." />
          </h2>
        </div>
        <div
          className="rounded-lg px-4 py-3"
          style={{ border: "1px solid var(--border)", background: "var(--surface)" }}
        >
          <span style={{ color: "var(--text)", fontSize: "0.9375rem", fontWeight: 500 }}>
            {currentProvider.label}
          </span>
          <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
            Fixed. Every request asks the gateway not to retain submitted content.
          </p>
        </div>
      </FadeIn>

      {/* API Key */}
      {(
        <FadeIn delay={0.12}
        className="rounded-xl p-6 mb-6"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
          <div className="flex items-center justify-between mb-5">
            <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
              API Key
              <HelpTooltip text="Your secret API key for the selected provider. Never share this — it authorizes all AI requests." />
            </h2>
            <SectionSaveButton dirty={credentialsDirty} saving={saving && savingSection === "credentials"} saved={savedSection === "credentials"} failed={saveError?.section === "credentials"} onClick={() => handleSave("credentials")} />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>API Key</label>
              {API_KEY_LINKS[provider] && (
                <a href={API_KEY_LINKS[provider]!.url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary-600)", fontSize: "0.8125rem" }}>
                  {API_KEY_LINKS[provider]!.label}
                </a>
              )}
            </div>
            <div className="relative">
              <input
                type={showApiKey ? "text" : "password"}
                value={aiApiKey}
                onChange={(e) => setAiApiKey(e.target.value)}
                placeholder={`Your ${currentProvider.label} API key`}
                className="w-full rounded-lg px-4 py-3 pr-12 transition-colors"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
              />
              <button type="button" onClick={() => setShowApiKey((v) => !v)} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-light)" }}>
                {showApiKey ? <EyeOff /> : <EyeOpen />}
              </button>
            </div>
          </div>
        </FadeIn>
      )}

      {/* Models */}
      <FadeIn delay={0.16}
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
            Models
            <HelpTooltip text="Override the default models for this provider. Leave blank to use provider defaults." />
          </h2>
          <SectionSaveButton dirty={modelsDirty} saving={saving && savingSection === "models"} saved={savedSection === "models"} failed={saveError?.section === "models"} onClick={() => handleSave("models")} />
        </div>
        <div className="space-y-4">
          <div>
            <label className="flex items-center gap-1.5 font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              Main Model
              <HelpTooltip text="Used for longer tasks like full meeting summaries, minutes, and detailed generation. Pick the most capable model your provider offers." />
            </label>
            <input
              type="text"
              value={aiModel}
              onChange={(e) => setAiModel(e.target.value)}
              placeholder={currentProvider.defaultModel}
              className="w-full rounded-lg px-4 py-3 transition-colors"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
            />
          </div>
          <div>
            <label className="flex items-center gap-1.5 font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              Lite Model
              <HelpTooltip text="Used for short, frequent tasks: writing-review suggestions, file descriptions and renaming, help answers and Do It For Me commands. A cheaper/smaller model is fine here." />
            </label>
            <input
              type="text"
              value={aiModelLite}
              onChange={(e) => setAiModelLite(e.target.value)}
              placeholder={currentProvider.defaultModelLite}
              className="w-full rounded-lg px-4 py-3 transition-colors"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
            />
          </div>
        </div>
        <div className="flex items-center gap-4 mt-5 pt-5" style={{ borderTop: "1px solid var(--border-light)" }}>
          <button
            type="button"
            onClick={handleTest}
            disabled={testStatus === "testing"}
            className="px-5 py-2.5 rounded-lg font-medium transition-all duration-200 disabled:opacity-60"
            style={{ background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text)", fontSize: "0.875rem" }}
          >
            {testStatus === "testing" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
            {testStatus === "testing" ? "Testing…" : "Test Connection"}
          </button>
          {testStatus === "success" && (
            <span style={{ color: "var(--success)", fontSize: "0.9375rem" }}>✓ {testMessage}</span>
          )}
          {testStatus === "error" && (
            <span style={{ color: "var(--danger)", fontSize: "0.9375rem" }}>✗ {testMessage}</span>
          )}
        </div>
      </FadeIn>

      {/* Minutes service */}
      <FadeIn delay={0.2}
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
            Minutes Service
            <HelpTooltip text="External service for AI Minute Maker. Leave blank if using the built-in provider." />
          </h2>
          <SectionSaveButton dirty={workerDirty} saving={saving && savingSection === "worker"} saved={savedSection === "worker"} failed={saveError?.section === "worker"} onClick={() => handleSave("worker")} />
        </div>
        <div>
          <label className="flex items-center gap-1.5 font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Board Minutes URL
            <HelpTooltip text="External service endpoint for AI Minute Maker. Leave blank if using the built-in AI provider." />
          </label>
          <input
            type="text"
            value={boardMinutesUrl}
            onChange={(e) => setBoardMinutesUrl(e.target.value)}
            placeholder="e.g., https://submit.boardminutemaker.com"
            className="w-full rounded-lg px-4 py-3 transition-colors"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
          />
        </div>
      </FadeIn>
      </>
      )}
    </div>
  );
}
