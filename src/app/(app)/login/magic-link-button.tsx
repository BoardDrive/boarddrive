"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/submit-button";

/**
 * "Email me a sign-in link" — collapsed to a single button until clicked, so
 * the login page doesn't ask for an email address up front when Google (or
 * nothing) is the district's main path. `action` is the server action passed
 * down from the login page's own signIn("resend", formData) call.
 */
export default function MagicLinkButton({
  action,
  redirectTo,
}: {
  action: (formData: FormData) => void | Promise<void>;
  redirectTo: string;
}) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full flex items-center justify-center px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg cursor-pointer"
        style={{
          border: "1px solid var(--border)",
          color: "var(--text)",
          fontSize: "0.9375rem",
        }}
      >
        Email me a sign-in link
      </button>
    );
  }

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="redirectTo" value={redirectTo} />
      <input
        type="email"
        name="email"
        required
        autoFocus
        placeholder="you@example.com"
        autoComplete="email"
        className="w-full px-4 py-3 rounded-xl text-sm"
        style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text)" }}
      />
      <SubmitButton
        pendingLabel="Sending…"
        className="w-full px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg cursor-pointer"
        style={{ background: "var(--primary-900)", color: "#fff", fontSize: "0.9375rem" }}
      >
        Send sign-in link
      </SubmitButton>
    </form>
  );
}
