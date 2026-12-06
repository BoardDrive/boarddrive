"use client";

import {
  Card,
  Field,
  SecretInput,
  SettingsTabs,
  TextInput,
  EyeOff,
  EyeOpen,
  usePlatformSettings,
  SaveErrorBanner,
  useVisibleSecrets,
} from "./_shared";
import { GoogleSignInSetupHelp, GoogleWorkspaceSmtpHelp } from "./_setup-help";

/* ── Key groupings ─────────────────────────────────────────────────── */
const oauthKeys = ["googleClientId", "googleClientSecret"];
const gcpProjectFields = ["googleServiceAccountKey", "gcpProjectId", "googleAppId", "gcpLocation"];
const pickerKeys = ["googlePickerApiKey"];
const emailKeys = [
  "emailProvider", "resendApiKey", "cloudflareAccountId", "cloudflareEmailApiToken",
  "smtpHost", "smtpPort", "smtpSecurity", "smtpUser", "smtpPassword",
  "emailFrom", "signupContactEmail",
];
const agendaEmailKeys = ["agendaEmailDomain", "agendaEmailWebhookSecret"];

export default function PlatformSettingsPage() {
  const { val, setVal, envOf, isDirty, handleSave, savingSection, failedSection, savedSection, loaded, saveError } = usePlatformSettings();
  const { visible: visibleSecrets, toggle: toggleSecret } = useVisibleSecrets();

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
          Shared settings inherited by all districts. Individual districts can override some of these.
        </p>
      </div>

      <SettingsTabs />

      <SaveErrorBanner error={saveError} />

      {/* Google Cloud — project identity used by every GCP-backed feature. */}
      <Card
        title="Google Cloud"
        description="Service account and project identity used by Drive, Picker, and AI features."
        dirty={isDirty(gcpProjectFields)}
        saving={savingSection === "gcp"}
        saved={savedSection === "gcp"}
        failed={failedSection === "gcp"}
        onSave={() => handleSave("gcp", gcpProjectFields)}
      >
        <Field label="Project ID" hint="Textual project identifier (e.g. 'boarddrive-com'). Auto-populated when you paste the service account JSON below." env={envOf("gcpProjectId")}>
          <TextInput value={val("gcpProjectId")} onChange={(v) => setVal("gcpProjectId", v)} placeholder="my-gcp-project" />
        </Field>
        <Field label="Project Number" hint="Numeric project number. Required for Google Picker. Find it on the GCP console dashboard." env={envOf("googleAppId")}>
          <TextInput value={val("googleAppId")} onChange={(v) => setVal("googleAppId", v)} placeholder="e.g., 679883344039" />
        </Field>
        <Field label="Location" hint="GCP location for region-bound APIs like Vertex AI and DLP. Common values: 'us-east1', 'us-central1', or 'global' (multi-region)." env={envOf("gcpLocation")}>
          <TextInput value={val("gcpLocation")} onChange={(v) => setVal("gcpLocation", v)} placeholder="us-east1" />
        </Field>
        <Field label="Service Account Key (JSON)" hint="Used for Drive and Vertex AI. Pasting a JSON fills in the Project ID above if it's empty." env={envOf("googleServiceAccountKey")}>
          <div className="relative">
            <textarea
              value={val("googleServiceAccountKey")}
              onChange={(e) => {
                const next = e.target.value;
                setVal("googleServiceAccountKey", next);
                // Auto-populate Project ID from the pasted JSON, but only if
                // the field is currently empty — never silently overwrite a
                // manual value.
                if (!val("gcpProjectId")) {
                  try {
                    const parsed = JSON.parse(next) as { project_id?: string };
                    if (parsed.project_id) setVal("gcpProjectId", parsed.project_id);
                  } catch {
                    // invalid JSON while typing — ignore
                  }
                }
              }}
              placeholder='{"type":"service_account","project_id":"...",...}'
              rows={visibleSecrets.has("googleServiceAccountKey") ? 8 : 3}
              className="w-full rounded-lg px-4 py-3 pr-12 transition-colors resize-y font-mono"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: visibleSecrets.has("googleServiceAccountKey") ? "var(--text)" : "transparent", textShadow: visibleSecrets.has("googleServiceAccountKey") ? "none" : "0 0 8px var(--text)", fontSize: "0.875rem" }}
            />
            <button type="button" onClick={() => toggleSecret("googleServiceAccountKey")} className="absolute right-3 top-3" style={{ color: "var(--text-light)" }}>
              {visibleSecrets.has("googleServiceAccountKey") ? <EyeOff /> : <EyeOpen />}
            </button>
          </div>
        </Field>
      </Card>

      {/* Google OAuth — user sign-in. */}
      <Card
        title="Google OAuth"
        description="Required for Google sign-in. One OAuth app for all districts."
        dirty={isDirty(oauthKeys)}
        saving={savingSection === "oauth"}
        saved={savedSection === "oauth"}
        failed={failedSection === "oauth"}
        onSave={() => handleSave("oauth", oauthKeys)}
      >
        <GoogleSignInSetupHelp />
        <Field label="Client ID" env={envOf("googleClientId")}>
          <TextInput value={val("googleClientId")} onChange={(v) => setVal("googleClientId", v)} placeholder="e.g., 123456789-abc.apps.googleusercontent.com" />
        </Field>
        <Field label="Client Secret" env={envOf("googleClientSecret")}>
          <SecretInput value={val("googleClientSecret")} onChange={(v) => setVal("googleClientSecret", v)} placeholder="OAuth client secret" visible={visibleSecrets.has("googleClientSecret")} onToggle={() => toggleSecret("googleClientSecret")} />
        </Field>
      </Card>

      {/* Google Picker — browser-side credential for the Drive file picker. */}
      <Card
        title="Google Picker"
        description="Browser API key used by the Drive file picker."
        dirty={isDirty(pickerKeys)}
        saving={savingSection === "picker"}
        saved={savedSection === "picker"}
        failed={failedSection === "picker"}
        onSave={() => handleSave("picker", pickerKeys)}
      >
        <Field label="Picker API Key" hint="Browser-restricted API key with Drive Picker access. Works together with the Project Number on the Google Cloud card." env={envOf("googlePickerApiKey")}>
          <SecretInput value={val("googlePickerApiKey")} onChange={(v) => setVal("googlePickerApiKey", v)} placeholder="API key with Drive Picker access" visible={visibleSecrets.has("googlePickerApiKey")} onToggle={() => toggleSecret("googlePickerApiKey")} />
        </Field>
      </Card>

      {/* Email */}
      <Card
        title="Email"
        description="Email service for notifications."
        dirty={isDirty(emailKeys)}
        saving={savingSection === "email"}
        saved={savedSection === "email"}
        failed={failedSection === "email"}
        onSave={() => handleSave("email", emailKeys)}
      >
        <Field label="Provider" hint="Which service sends every outgoing email. Switching takes effect within a minute of saving; the other providers' credentials are kept, so switching back is another save." env={envOf("emailProvider")}>
          <select
            value={val("emailProvider") || "resend"}
            onChange={(e) => setVal("emailProvider", e.target.value)}
            className="w-full rounded-lg px-4 py-3"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
          >
            <option value="resend">Resend</option>
            <option value="cloudflare">Cloudflare Email Service</option>
            <option value="smtp">Your own mail server (SMTP), e.g. Google Workspace</option>
          </select>
        </Field>
        {(val("emailProvider") || "resend") === "resend" && (
          <Field label="Resend API Key" env={envOf("resendApiKey")}>
            <SecretInput value={val("resendApiKey")} onChange={(v) => setVal("resendApiKey", v)} placeholder="re_..." visible={visibleSecrets.has("resendApiKey")} onToggle={() => toggleSecret("resendApiKey")} />
          </Field>
        )}
        {val("emailProvider") === "cloudflare" && (
          <>
            <Field label="Cloudflare Account ID" hint="The account whose Email Service has the sending domain onboarded." env={envOf("cloudflareAccountId")}>
              <TextInput value={val("cloudflareAccountId")} onChange={(v) => setVal("cloudflareAccountId", v)} placeholder="32-character account ID" />
            </Field>
            <Field label="Cloudflare Email API Token" hint="An API token with the email-sending permission on that account." env={envOf("cloudflareEmailApiToken")}>
              <SecretInput value={val("cloudflareEmailApiToken")} onChange={(v) => setVal("cloudflareEmailApiToken", v)} placeholder="API token" visible={visibleSecrets.has("cloudflareEmailApiToken")} onToggle={() => toggleSecret("cloudflareEmailApiToken")} />
            </Field>
          </>
        )}
        {val("emailProvider") === "smtp" && (
          <>
            <GoogleWorkspaceSmtpHelp />
            <Field label="SMTP host" hint="For Google Workspace: smtp-relay.gmail.com." env={envOf("smtpHost")}>
              <TextInput value={val("smtpHost")} onChange={(v) => setVal("smtpHost", v)} placeholder="smtp-relay.gmail.com" />
            </Field>
            <Field label="Port" hint="587 (STARTTLS) for almost every server; 465 for servers that use TLS from the start. Blank means 587." env={envOf("smtpPort")}>
              <TextInput value={val("smtpPort")} onChange={(v) => setVal("smtpPort", v)} placeholder="587" />
            </Field>
            <Field label="Security" hint="The connection is always encrypted; this only chooses how. Blank picks from the port." env={envOf("smtpSecurity")}>
              <select
                value={val("smtpSecurity")}
                onChange={(e) => setVal("smtpSecurity", e.target.value)}
                className="w-full rounded-lg px-4 py-3"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
              >
                <option value="">Automatic (from the port)</option>
                <option value="starttls">STARTTLS (port 587)</option>
                <option value="tls">TLS (port 465)</option>
              </select>
            </Field>
            <Field label="Username" hint="The account mail is sent from. Leave both username and password blank only if your relay admits this server by IP address." env={envOf("smtpUser")}>
              <TextInput value={val("smtpUser")} onChange={(v) => setVal("smtpUser", v)} placeholder="boarddrive@yourdistrict.org" />
            </Field>
            <Field label="Password" hint="For Google, an app password for that account, not its normal password." env={envOf("smtpPassword")}>
              <SecretInput value={val("smtpPassword")} onChange={(v) => setVal("smtpPassword", v)} placeholder="App password" visible={visibleSecrets.has("smtpPassword")} onToggle={() => toggleSecret("smtpPassword")} />
            </Field>
          </>
        )}
        <Field label="From address" hint="Sender for outgoing emails (sign-in links, minutes delivery). With Resend or Cloudflare its domain must be verified there; with SMTP it must be an address your mail server lets the username send as. Left blank with Resend, mail goes out as boarddrive@ your verified Resend domain." env={envOf("emailFrom")}>
          <TextInput value={val("emailFrom")} onChange={(v) => setVal("emailFrom", v)} placeholder="BoardDrive <noreply@yourdomain.org>" />
        </Field>
        <Field label="Signup notifications to" hint="Gets an email whenever a district signs up for a free account, and trial requests from addresses the signup gate refused. Blank uses PLATFORM_ADMIN_EMAIL." env={envOf("signupContactEmail")}>
          <TextInput value={val("signupContactEmail")} onChange={(v) => setVal("signupContactEmail", v)} placeholder="you@example.com" />
        </Field>
      </Card>

      {/* Email to Agenda — inbound */}
      <Card
        title="Email to Agenda (inbound)"
        description="Where districts email agenda items. Mail arrives at an Email Routing rule on this domain, and the intake Worker (services/email-intake) posts it here."
        dirty={isDirty(agendaEmailKeys)}
        saving={savingSection === "agendaEmail"}
        saved={savedSection === "agendaEmail"}
        failed={failedSection === "agendaEmail"}
        onSave={() => handleSave("agendaEmail", agendaEmailKeys)}
      >
        <Field label="Receiving domain" hint="The domain (or subdomain) onboarded to Cloudflare Email Routing with an agenda@ rule that sends to the intake Worker, e.g. in.boarddrive.com. Districts are shown agenda+<district>.<token>@ this domain. Blank uses AGENDA_EMAIL_DOMAIN." env={envOf("agendaEmailDomain")}>
          <TextInput value={val("agendaEmailDomain")} onChange={(v) => setVal("agendaEmailDomain", v)} placeholder="in.yourdomain.org" />
        </Field>
        <Field label="Worker signing secret" hint="whsec_ followed by base64 (openssl rand -base64 32). The same value goes on the Worker as WEBHOOK_SECRET; deliveries that are not signed with it are refused. Blank uses AGENDA_EMAIL_WEBHOOK_SECRET." env={envOf("agendaEmailWebhookSecret")}>
          <SecretInput value={val("agendaEmailWebhookSecret")} onChange={(v) => setVal("agendaEmailWebhookSecret", v)} placeholder="whsec_..." visible={visibleSecrets.has("agendaEmailWebhookSecret")} onToggle={() => toggleSecret("agendaEmailWebhookSecret")} />
        </Field>
      </Card>

      {/* Cron */}
    </div>
  );
}
