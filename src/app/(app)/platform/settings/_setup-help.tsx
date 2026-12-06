"use client";

import { useState, useSyncExternalStore } from "react";

/* ── Step-by-step help on /platform/settings ──────────────────────────
 * For a district IT person setting up a self-hosted install, where the
 * platform admin IS the district. The Google console moves its menus around,
 * so the steps name what to look for rather than promising exact clicks.
 */

function HelpBox({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details
      className="rounded-lg px-4 py-3 mb-4"
      style={{ border: "1px solid var(--border)", background: "var(--surface-warm, var(--surface))" }}
    >
      <summary className="cursor-pointer font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
        {title}
      </summary>
      <div className="mt-3 space-y-2" style={{ color: "var(--text-muted)", fontSize: "0.875rem", lineHeight: 1.5 }}>
        {children}
      </div>
    </details>
  );
}

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="flex items-center gap-2 flex-wrap">
      <code
        className="rounded px-2 py-1 break-all"
        style={{ background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text)" }}
      >
        {value}
      </code>
      <button
        type="button"
        className="rounded px-2 py-1 text-sm"
        style={{ border: "1px solid var(--border)", color: "var(--text)" }}
        onClick={() => {
          navigator.clipboard
            ?.writeText(value)
            .then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            })
            .catch(() => {});
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

/** This site's origin, read after mount (the page also renders on the server). */
const noSubscribe = () => () => {};
function useOrigin(): string | null {
  return useSyncExternalStore(
    noSubscribe,
    () => window.location.origin,
    () => null
  );
}

export function GoogleSignInSetupHelp() {
  const origin = useOrigin();
  const redirect = origin ? `${origin}/api/auth/callback/google` : null;
  return (
    <HelpBox title="How to set up Google sign-in (about 10 minutes)">
      <ol className="list-decimal pl-5 space-y-2">
        <li>
          Open the Google Cloud console (console.cloud.google.com) signed in with your district&apos;s Google
          Workspace admin account, and create a project (for example &ldquo;BoardDrive&rdquo;).
        </li>
        <li>
          Open the OAuth consent setup (shown as <strong>Google Auth Platform</strong>, or <strong>APIs &amp;
          Services → OAuth consent screen</strong> in older menus). Give the app a name and support email. For
          the audience choose <strong>Internal</strong> so only accounts in your Workspace can sign in. Choose
          External only if board members sign in with personal Gmail addresses.
        </li>
        <li>
          Create an OAuth client: application type <strong>Web application</strong>. Under{" "}
          <strong>Authorized redirect URIs</strong>, add exactly:
          <div className="mt-2">
            {redirect ? <CopyValue value={redirect} /> : <span>(loading this site&apos;s address…)</span>}
          </div>
          <div className="mt-1">
            This is this site&apos;s address. If people use a different address (a custom domain), add that one
            instead, ending in <code>/api/auth/callback/google</code>.
          </div>
        </li>
        <li>
          Create the client, then copy its <strong>Client ID</strong> and <strong>Client secret</strong> into the
          fields below and press Save. The Sign in with Google button appears on your login page within a minute.
        </li>
      </ol>
    </HelpBox>
  );
}

export function GoogleWorkspaceSmtpHelp() {
  return (
    <HelpBox title="How to send through Google Workspace (about 10 minutes)">
      <ol className="list-decimal pl-5 space-y-2">
        <li>
          Pick the account mail will come from, for example <code>boarddrive@yourdistrict.org</code>. Turn on
          2-Step Verification for it, then create an <strong>app password</strong> at
          myaccount.google.com/apppasswords. That app password goes in the Password field below.
        </li>
        <li>
          In the Google Admin console (admin.google.com) go to <strong>Apps → Google Workspace → Gmail →
          Routing</strong> and configure <strong>SMTP relay service</strong>: allowed senders &ldquo;Only
          addresses in my domains&rdquo;, tick <strong>Require SMTP Authentication</strong> and{" "}
          <strong>Require TLS encryption</strong>. You can skip the IP allowlist: hosted servers change address.
        </li>
        <li>
          Fill in below: Host <code>smtp-relay.gmail.com</code>, Port <code>587</code>, Security STARTTLS,
          Username the account from step 1, Password its app password. Set the From address to that same
          account, for example <code>BoardDrive &lt;boarddrive@yourdistrict.org&gt;</code>.
        </li>
        <li>
          Save, then check <strong>Settings → Services → SMTP mail server</strong>: it connects and logs in
          without sending anything. Then send yourself a sign-in link to confirm a real message arrives.
        </li>
      </ol>
      <p>
        Without the Admin console, the account alone also works: Host <code>smtp.gmail.com</code>, Port{" "}
        <code>587</code>, same username and app password. Google applies lower daily sending limits to that route.
      </p>
    </HelpBox>
  );
}
