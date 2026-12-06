"use client";

import { useState } from "react";
import {
  Card,
  Field,
  SecretInput,
  SettingsTabs,
  TextInput,
  usePlatformSettings,
  SaveErrorBanner,
  useVisibleSecrets,
} from "../_shared";
import { AI_PROVIDER_DEFAULTS } from "@/ee/client";
import { Loader2 } from "lucide-react";

/* ── Pro-only key groupings ───────────────────────────────────────── */
const aiKeys = ["aiApiKey", "aiGatewayUseOidc", "aiModel", "aiModelLite", "aiModelDecision"];
const piiKeys = ["redactionDenyList", "redactionAllowList"];
const ocrKeys = ["ocrEnabled", "documentAiProcessorId", "documentAiLocation"];
const serviceKeys = ["boardMinutesUrl"];
const transcriptionKeys = ["supadataApiKey", "deepgramApiKey", "audioSttModel"];
const voiceKeys = [
  "aiModelVoice",
  "aiModelTts",
  "aiVoiceName",
  "twilioAccountSid",
  "twilioAuthToken",
  "twilioFromNumber",
  "voiceBridgeUrl",
  "voiceBridgeSecret",
  "featureRequestCallsEnabled",
];
const mcpKeys = ["mcpServerEnabled", "mcpServerUrl", "mcpServerSecret", "mcpOAuthRedirectHosts"];
const reviewKeys = ["reviewToolEnabled", "reviewGithubRepo", "reviewGithubToken"];

export default function PlatformProSettingsPage() {
  const { val, setVal, envOf, isOn, toggle, isDirty, handleSave, savingSection, failedSection, savedSection, loaded, saveError } = usePlatformSettings();
  const { visible: visibleSecrets, toggle: toggleSecret } = useVisibleSecrets();
  const [aiTesting, setAiTesting] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  async function handleTestAI() {
    setAiTesting(true);
    setAiTestResult(null);
    try {
      const res = await fetch("/api/admin/settings/test/ai");
      const json = await res.json() as { ok?: boolean; message?: string; error?: string };
      setAiTestResult({
        ok: !!json.ok,
        message: json.message ?? json.error ?? (res.ok ? "Unknown response" : `HTTP ${res.status}`),
      });
      setTimeout(() => setAiTestResult(null), 15_000);
    } catch {
      setAiTestResult({ ok: false, message: "Network error" });
    } finally {
      setAiTesting(false);
    }
  }
  // Vercel uses its own gateway key; everything else uses the shared aiApiKey field.
  const currentProvider = val("aiProvider") || "vercel";
  const usesApiKey = true;
  // Show the current provider's default model names as placeholders so admins
  // can see exactly what they'd get by leaving the fields empty.
  // Derived from AI_PROVIDER_DEFAULTS rather than restated. This was a
  // hand-written duplicate of that object's shape, which meant every new model
  // setting had to be added in two more places — and forgetting either one
  // failed to typecheck here rather than where the model was added.
  type ProviderDefaults = Record<
    keyof (typeof AI_PROVIDER_DEFAULTS)["vercel"],
    string
  >;
  const defaults = AI_PROVIDER_DEFAULTS as Record<string, ProviderDefaults> | null;
  const emptyDefaults = Object.fromEntries(
    Object.keys(AI_PROVIDER_DEFAULTS.vercel).map((key) => [key, ""])
  ) as ProviderDefaults;
  const providerDefaults = defaults?.[currentProvider] ?? defaults?.vercel ?? emptyDefaults;

  if (!loaded) {
    return (
      <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
        <p style={{ color: "var(--text-muted)" }}>Loading settings...</p>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      <div className="mb-6">
        <h1
          className="font-semibold tracking-tight mt-1"
          style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
        >
          Platform Settings
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
          AI and minutes generation — applies across all paid districts.
        </p>
      </div>

      <SettingsTabs />

      <SaveErrorBanner error={saveError} />

      {/* LLM Provider — which LLM the app calls for summaries, writing review,
          and other generative features. */}
      <Card
        title="LLM Provider"
        description="Which language model the app calls for summaries, writing review, and other generative features."
        dirty={isDirty(aiKeys)}
        saving={savingSection === "ai"}
        saved={savedSection === "ai"}
        failed={failedSection === "ai"}
        onSave={() => handleSave("ai", aiKeys)}
      >
        <Field label="Provider" hint="Fixed. Every model call runs through the Vercel AI Gateway with zero data retention requested; the provider is not configurable so that guarantee cannot be turned off from this page.">
          <div
            className="w-full rounded-lg px-4 py-3"
            style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text)", fontSize: "1rem" }}
          >
            Vercel AI Gateway
          </div>
        </Field>
        {usesApiKey && (
          <Field label="API Key" hint="Vercel AI Gateway key (vck_...), or provider API key for direct integrations. Also used for the policy Library's embeddings and reranking (Voyage, via the gateway) — no separate key needed." env={envOf("aiApiKey")}>
            <SecretInput value={val("aiApiKey")} onChange={(v) => setVal("aiApiKey", v)} placeholder="API key" visible={visibleSecrets.has("aiApiKey")} onToggle={() => toggleSecret("aiApiKey")} />
          </Field>
        )}
        <Field
          label="Or use this Vercel project's connection"
          hint="On Vercel, the gateway can accept this project's own sign-in token in place of a key; usage is billed to the Vercel team that owns the project. Ignored while an API key is set. With neither, AI is off for every district on this deployment."
          env={envOf("aiGatewayUseOidc")}
        >
          <button
            type="button"
            onClick={() => toggle("aiGatewayUseOidc")}
            className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors"
            style={{ background: isOn("aiGatewayUseOidc") ? "var(--primary-900)" : "#9ca3af" }}
            aria-pressed={isOn("aiGatewayUseOidc")}
            aria-label="Use this Vercel project's connection for AI"
          >
            <span
              className="inline-block h-4 w-4 rounded-full bg-white transition-transform shadow-sm"
              style={{ transform: isOn("aiGatewayUseOidc") ? "translateX(24px)" : "translateX(4px)" }}
            />
          </button>
        </Field>
        <Field label="Standard model" hint="Minutes (including placing sections in a recording for segmented minutes), item summaries, podcast scripts, Quality Review, Ask this document, the targeted Legal, Contract, Learning and Board-questions reviews, and the platform review tool." env={envOf("aiModel")}>
          <TextInput value={val("aiModel")} onChange={(v) => setVal("aiModel", v)} placeholder={`Default: ${providerDefaults.model}`} />
        </Field>
        <Field label="Lite model" hint="Lighter, cheaper work: file descriptions and names, attachment summaries, writing review, the help assistant's answers and Do It For Me commands." env={envOf("aiModelLite")}>
          <TextInput value={val("aiModelLite")} onChange={(v) => setVal("aiModelLite", v)} placeholder={`Default: ${providerDefaults.modelLite}`} />
        </Field>
        <Field label="Decision model" hint="Answers yes/no and pick-one questions on the gateway's TypeSafe endpoint: which help guides match a question, which pages of a document answer a question (phone briefings, Ask this document), which earlier meetings Quality Review compares with, and the attachment privacy check. Must be a decision model (e.g. typesafe-ai/jev). Each of these falls back to a non-AI answer if the call fails, except the privacy check, which marks the file as not checked." env={envOf("aiModelDecision")}>
          <TextInput value={val("aiModelDecision")} onChange={(v) => setVal("aiModelDecision", v)} placeholder={`Default: ${providerDefaults.modelDecision}`} />
        </Field>
        <div className="flex items-center gap-3 pt-1">
          <button
            type="button"
            onClick={handleTestAI}
            disabled={aiTesting}
            className="px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-60"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text-muted)" }}
          >
            {aiTesting && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
            {aiTesting ? "Testing…" : "Test connection"}
          </button>
          {aiTestResult && (
            <span
              className="text-sm font-medium"
              style={{ color: aiTestResult.ok ? "var(--success)" : "var(--danger)" }}
            >
              {aiTestResult.ok ? "✓" : "✗"} {aiTestResult.message}
            </span>
          )}
        </div>
      </Card>

      {/* PII Redaction — runs in-process over pattern recognizers plus name
          detection. Always on and fail-closed: there is deliberately no toggle,
          because a switch that disables redaction is a switch that silently
          sends student data. The two lists below tune it. */}
      <Card
        title="PII Redaction"
        description="Attachment text is scanned in-process and personal information removed before anything reaches the AI provider. Always on — if redaction cannot complete, the content is not sent."
        dirty={isDirty(piiKeys)}
        saving={savingSection === "pii"}
        saved={savedSection === "pii"}
        failed={failedSection === "pii"}
        onSave={() => handleSave("pii", piiKeys)}
      >
        <Field
          label="Always redact these terms"
          hint="One per line, or comma-separated. Intended for neighborhood and subdivision names, street names, and bus routes — the local geography that identifies a family. This is public geography, not student data." env={envOf("redactionDenyList")}>
          <textarea
            value={val("redactionDenyList")}
            onChange={(e) => setVal("redactionDenyList", e.target.value)}
            rows={4}
            className="w-full rounded-lg px-4 py-3"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
            placeholder={"Oakwood Estates\nSunset Ridge\nRoute 12"}
          />
        </Field>
        <Field
          label="Never redact these terms"
          hint="District facility addresses, school names, and the district name. Without these, address matching removes the meeting location from every summary. Board and staff names are allowed automatically from your user list." env={envOf("redactionAllowList")}>
          <textarea
            value={val("redactionAllowList")}
            onChange={(e) => setVal("redactionAllowList", e.target.value)}
            rows={4}
            className="w-full rounded-lg px-4 py-3"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
            placeholder={"Lincoln Elementary\n1200 District Office Rd"}
          />
        </Field>
      </Card>

      {/* OCR Fallback — when pdf-parse can't read a PDF (image-only / scanned),
          send the trimmed PDF to Google Cloud Document AI so the AI summary and
          DLP redaction still have text to work with. */}
      <Card
        title="OCR Fallback"
        description="When a PDF has no text layer (scanned / image-only), fall back to Google Cloud Document AI so summaries and PII redaction still run."
        dirty={isDirty(ocrKeys)}
        saving={savingSection === "ocr"}
        saved={savedSection === "ocr"}
        failed={failedSection === "ocr"}
        onSave={() => handleSave("ocr", ocrKeys)}
      >
        <Field
          label="Enable OCR fallback"
          hint="Requires the service account on the Core tab to have the 'Document AI API User' role and a Document OCR processor created in GCP. ~$1.50 per 1 000 pages, only billed when pdf-parse fails." env={envOf("ocrEnabled")}>
          <button
            type="button"
            onClick={() => toggle("ocrEnabled")}
            className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors"
            style={{ background: isOn("ocrEnabled") ? "var(--primary-900)" : "#9ca3af" }}
            aria-pressed={isOn("ocrEnabled")}
          >
            <span
              className="inline-block h-4 w-4 rounded-full bg-white transition-transform shadow-sm"
              style={{ transform: isOn("ocrEnabled") ? "translateX(24px)" : "translateX(4px)" }}
            />
          </button>
        </Field>
        <Field label="Document AI Processor ID" hint="Create a 'Document OCR' processor in GCP Console → Document AI, then paste its ID here." env={envOf("documentAiProcessorId")}>
          <TextInput value={val("documentAiProcessorId")} onChange={(v) => setVal("documentAiProcessorId", v)} placeholder="abc123def456" />
        </Field>
        <Field label="Document AI Location" hint="Region where the processor was created. Defaults to 'us' when blank." env={envOf("documentAiLocation")}>
          <TextInput value={val("documentAiLocation")} onChange={(v) => setVal("documentAiLocation", v)} placeholder="Default: us" />
        </Field>
      </Card>

      {/* Minutes service */}
      <Card
        title="Minutes Service"
        description="External service for minutes generation."
        dirty={isDirty(serviceKeys)}
        saving={savingSection === "services"}
        saved={savedSection === "services"}
        failed={failedSection === "services"}
        onSave={() => handleSave("services", serviceKeys)}
      >
        <Field label="Board Minutes URL" hint="URL of the boardminutemaker service." env={envOf("boardMinutesUrl")}>
          <TextInput value={val("boardMinutesUrl")} onChange={(v) => setVal("boardMinutesUrl", v)} placeholder="https://submit.boardminutemaker.com" />
        </Field>
      </Card>

      {/* Transcription */}
      <Card
        title="Transcription"
        description="Speech-to-text and YouTube transcript services for AI Minute Maker."
        dirty={isDirty(transcriptionKeys)}
        saving={savingSection === "transcription"}
        saved={savedSection === "transcription"}
        failed={failedSection === "transcription"}
        onSave={() => handleSave("transcription", transcriptionKeys)}
      >
        <Field label="Supadata API Key" hint="Used to fetch YouTube transcripts. Get a key at supadata.ai." env={envOf("supadataApiKey")}>
          <SecretInput value={val("supadataApiKey")} onChange={(v) => setVal("supadataApiKey", v)} placeholder="Supadata API key" visible={visibleSecrets.has("supadataApiKey")} onToggle={() => toggleSecret("supadataApiKey")} />
        </Field>
        <Field label="Deepgram API Key" hint="Used for audio transcription of uploaded meeting recordings." env={envOf("deepgramApiKey")}>
          <SecretInput value={val("deepgramApiKey")} onChange={(v) => setVal("deepgramApiKey", v)} placeholder="Deepgram API key" visible={visibleSecrets.has("deepgramApiKey")} onToggle={() => toggleSecret("deepgramApiKey")} />
        </Field>
        <Field label="STT Model" hint="Speech-to-text model override. Defaults to nova-3 when blank." env={envOf("audioSttModel")}>
          <TextInput value={val("audioSttModel")} onChange={(v) => setVal("audioSttModel", v)} placeholder="Default: nova-3" />
        </Field>
      </Card>

      {/* Phone briefings — "Call me about this meeting". Twilio places the
          call, the voice bridge (services/voice-bridge) carries the audio,
          and the realtime model runs through the AI Gateway. See src/ee/voice. */}
      <Card
        title="Phone Briefings"
        description="Outbound AI phone calls that brief a board member on a published agenda. Needs a Twilio number and a running voice bridge; districts switch it on under AI Tools."
        dirty={isDirty(voiceKeys)}
        saving={savingSection === "voice"}
        saved={savedSection === "voice"}
        failed={failedSection === "voice"}
        onSave={() => handleSave("voice", voiceKeys)}
      >
        <Field label="Voice model" hint="Realtime speech-to-speech model on the AI Gateway." env={envOf("aiModelVoice")}>
          <TextInput value={val("aiModelVoice")} onChange={(v) => setVal("aiModelVoice", v)} placeholder={`Default: ${providerDefaults.modelVoice}`} />
        </Field>
        <Field label="Podcast voice model" hint="Text-to-speech model on the AI Gateway for podcast audio. Leave empty to keep Google Cloud TTS." env={envOf("aiModelTts")}>
          <TextInput value={val("aiModelTts")} onChange={(v) => setVal("aiModelTts", v)} placeholder={`Blank = Google TTS. Suggested: ${providerDefaults.modelTts}`} />
        </Field>
        <Field label="Voice" hint="Provider voice name. Leave empty for the model's default voice." env={envOf("aiVoiceName")}>
          <TextInput value={val("aiVoiceName")} onChange={(v) => setVal("aiVoiceName", v)} placeholder="Default voice" />
        </Field>
        <Field label="Twilio Account SID" hint="From the Twilio console (AC…)." env={envOf("twilioAccountSid")}>
          <TextInput value={val("twilioAccountSid")} onChange={(v) => setVal("twilioAccountSid", v)} placeholder="AC…" />
        </Field>
        <Field label="Twilio Auth Token" hint="Places calls, and verifies that webhooks really came from Twilio." env={envOf("twilioAuthToken")}>
          <SecretInput value={val("twilioAuthToken")} onChange={(v) => setVal("twilioAuthToken", v)} placeholder="Twilio auth token" visible={visibleSecrets.has("twilioAuthToken")} onToggle={() => toggleSecret("twilioAuthToken")} />
        </Field>
        <Field label="Caller ID number" hint="The Twilio number calls come from, in E.164 form." env={envOf("twilioFromNumber")}>
          <TextInput value={val("twilioFromNumber")} onChange={(v) => setVal("twilioFromNumber", v)} placeholder="+16305550100" />
        </Field>
        <Field label="Voice bridge URL" hint="Public https:// URL of the voice bridge service. Twilio streams call audio to its /twilio WebSocket." env={envOf("voiceBridgeUrl")}>
          <TextInput value={val("voiceBridgeUrl")} onChange={(v) => setVal("voiceBridgeUrl", v)} placeholder="https://voice-bridge.example.com" />
        </Field>
        <Field label="Voice bridge secret" hint="Shared with the bridge as VOICE_BRIDGE_SECRET. Authenticates the bridge to this app and this app to the bridge." env={envOf("voiceBridgeSecret")}>
          <SecretInput value={val("voiceBridgeSecret")} onChange={(v) => setVal("voiceBridgeSecret", v)} placeholder="Shared secret" visible={visibleSecrets.has("voiceBridgeSecret")} onToggle={() => toggleSecret("voiceBridgeSecret")} />
        </Field>
        <Field label="Feature-request calls" hint="Lets every district's superusers, on any plan, ask for a call from the account menu. The agent asks a few questions about the feature they want and emails the summary to PLATFORM_ADMIN_EMAIL, with a copy to them. Uses the Twilio number and voice bridge above." env={envOf("featureRequestCallsEnabled")}>
          <button
            type="button"
            onClick={() => toggle("featureRequestCallsEnabled")}
            className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors"
            style={{ background: isOn("featureRequestCallsEnabled") ? "var(--primary-900)" : "#9ca3af" }}
            aria-pressed={isOn("featureRequestCallsEnabled")}
          >
            <span
              className="inline-block h-4 w-4 rounded-full bg-white transition-transform shadow-sm"
              style={{ transform: isOn("featureRequestCallsEnabled") ? "translateX(24px)" : "translateX(4px)" }}
            />
          </button>
        </Field>
      </Card>

      {/* AI assistant connector — services/mcp-server. Lets a board member
          or admin connect Grok (or another MCP client) to read the agendas
          they can see. Deployment-wide: one switch for every district. See
          src/lib/mcp. */}
      <Card
        title="AI Assistant Connector (MCP)"
        description="Lets board members and admins connect a chat assistant such as Claude, ChatGPT or Grok to read the public parts of the agendas they can open in the app, drafts and reviews included where their role allows. Closed session, private items and attachments, and board-only notes are never served. Published agendas go out as the public sees them; draft and review text is PII-redacted. The assistant's vendor is outside the AI Gateway's zero-data-retention terms. Each person connects from their chat assistant by signing in to BoardDrive and approving it."
        dirty={isDirty(mcpKeys)}
        saving={savingSection === "mcp"}
        saved={savedSection === "mcp"}
        failed={failedSection === "mcp"}
        onSave={() => handleSave("mcp", mcpKeys)}
      >
        <Field label="Enable connector" hint="On for every district on this deployment. Off hides the account-menu entry and stops every existing token working until it is turned back on." env={envOf("mcpServerEnabled")}>
          <button
            type="button"
            onClick={() => toggle("mcpServerEnabled")}
            className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors"
            style={{ background: isOn("mcpServerEnabled") ? "var(--primary-900)" : "#9ca3af" }}
            aria-pressed={isOn("mcpServerEnabled")}
          >
            <span
              className="inline-block h-4 w-4 rounded-full bg-white transition-transform shadow-sm"
              style={{ transform: isOn("mcpServerEnabled") ? "translateX(24px)" : "translateX(4px)" }}
            />
          </button>
        </Field>
        <Field label="MCP server URL" hint="Public https:// origin of the MCP service — the same value as its PUBLIC_URL. Each person is shown their district's URL under it (…/d/{district}/mcp) to paste into their chat assistant." env={envOf("mcpServerUrl")}>
          <TextInput value={val("mcpServerUrl")} onChange={(v) => setVal("mcpServerUrl", v)} placeholder="https://mcp.example.com" />
        </Field>
        <Field label="MCP server secret" hint="Shared with the service as MCP_SERVER_SECRET. Authenticates the service to this app." env={envOf("mcpServerSecret")}>
          <SecretInput value={val("mcpServerSecret")} onChange={(v) => setVal("mcpServerSecret", v)} placeholder="Shared secret" visible={visibleSecrets.has("mcpServerSecret")} onToggle={() => toggleSecret("mcpServerSecret")} />
        </Field>
        <Field label="Allowed chat assistants" hint="Hosts a sign-in may return to, comma-separated; each also covers its subdomains. Leave empty for the defaults. A host not listed here cannot complete a connection." env={envOf("mcpOAuthRedirectHosts")}>
          <TextInput value={val("mcpOAuthRedirectHosts")} onChange={(v) => setVal("mcpOAuthRedirectHosts", v)} placeholder="claude.ai, chatgpt.com, chat.openai.com, grok.com, x.ai" />
        </Field>
      </Card>

      {/* Platform review tool — /platform/review, src/ee/review. Platform
          admins only; reads schema, statistics and code, never district rows. */}
      <Card
        title="Review"
        description="A chat on the Review page that answers questions about a district's database and the code, using read-only tools. Its database queries run as a restricted role: it sees schema, indexes, sizes, query statistics, people and sign-in activity (names, emails, roles) and meeting metadata (titles, dates, status), never agenda, minutes or transcript text, phone numbers or credentials. Model calls go through the AI Gateway with zero data retention. Every tool call is logged."
        dirty={isDirty(reviewKeys)}
        saving={savingSection === "review"}
        saved={savedSection === "review"}
        failed={failedSection === "review"}
        onSave={() => handleSave("review", reviewKeys)}
      >
        <Field label="Enable review tool" hint="For platform admins on this deployment. Not tied to any district's AI switch." env={envOf("reviewToolEnabled")}>
          <button
            type="button"
            onClick={() => toggle("reviewToolEnabled")}
            className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors"
            style={{ background: isOn("reviewToolEnabled") ? "var(--primary-900)" : "#9ca3af" }}
            aria-pressed={isOn("reviewToolEnabled")}
          >
            <span
              className="inline-block h-4 w-4 rounded-full bg-white transition-transform shadow-sm"
              style={{ transform: isOn("reviewToolEnabled") ? "translateX(24px)" : "translateX(4px)" }}
            />
          </button>
        </Field>
        <Field label="GitHub repository" hint="owner/name of the product's repository." env={envOf("reviewGithubRepo")}>
          <TextInput value={val("reviewGithubRepo")} onChange={(v) => setVal("reviewGithubRepo", v)} placeholder="owner/repository" />
        </Field>
        <Field label="GitHub token" hint="A fine-grained token limited to that one repository with Contents: Read-only and nothing else. Without it the database tools still work and the code tools say they are not configured." env={envOf("reviewGithubToken")}>
          <SecretInput value={val("reviewGithubToken")} onChange={(v) => setVal("reviewGithubToken", v)} placeholder="github_pat_…" visible={visibleSecrets.has("reviewGithubToken")} onToggle={() => toggleSecret("reviewGithubToken")} />
        </Field>
      </Card>
    </div>
  );
}
