"use client";

import { useState } from "react";
import { signIn } from "next-auth/react";
import type { PlatformSwitchMethod } from "@/lib/platform-switch";
import { PLATFORM_HOME, endSelfOverlay } from "@/lib/platform-return";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

/**
 * The dialog behind the account dropdown's **Platform Admin** entry, for the
 * operator whose district account carries PLATFORM_ADMIN_EMAIL: a way into
 * /platform without signing out and finding the platform login door.
 *
 * The server decides whether that entry exists at all
 * (`resolvePlatformSwitch`); this only draws the door it names. Both sign-in
 * paths go through the ordinary sign-in — Google verifies the address, the
 * password is checked against PLATFORM_ADMIN_PASSWORD_HASH by the same
 * rate-limited `authorize()` the platform login uses. The district session is
 * replaced by the platform one on success, and left untouched if the operator
 * backs out.
 *
 * The menu item itself lives in the nav — it has to, to sit beside Sign Out —
 * and this renders OUTSIDE the menu: Radix unmounts `DropdownMenuContent` the
 * moment an item is selected, which would take a dialog inside it along with
 * it. So the ask arrives as the `requested` prop rather than from a trigger of
 * its own.
 */
export default function PlatformAdminSwitch({
  method,
  email,
  requested,
  onRequestedChange,
}: {
  method: PlatformSwitchMethod;
  /** The signed-in address; equals PLATFORM_ADMIN_EMAIL by construction. */
  email: string;
  /**
   * The operator asked for the platform console — they picked the menu item,
   * or, in "return" mode, that item's own attempt failed and needs reporting.
   */
  requested: boolean;
  /** Clear the ask, when the operator backs out of the dialog. */
  onRequestedChange: (requested: boolean) => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // "return": already the platform admin, just wearing their district account
  // via the Open action's overlay. Dropping it needs no sign-in and nothing to
  // confirm, so the menu item does it on the spot (endSelfOverlay) and only
  // asks for this dialog when that request FAILED — which is why the copy
  // below reads as a retry rather than a question.
  const isReturn = method === "return";

  function closeDialog() {
    setPassword("");
    setError(null);
    onRequestedChange(false);
  }

  /** The dialog's button in "return" mode: the attempt that failed, once more. */
  async function retryReturn() {
    setBusy(true);
    setError(null);
    if (!(await endSelfOverlay())) {
      setBusy(false);
      // The description already explains the first failure; this is what says
      // the retry failed too, rather than silently re-enabling the button.
      setError("Still couldn't reach the platform console. Try again in a moment.");
    }
  }

  /**
   * Unbind the browser from this district before signing in.
   *
   * The `bd-login-tenant` cookie scopes a sign-in to one district's database,
   * and it may still be warm from that district's login page. A platform-admin
   * sign-in must not be bound to a district DB (the platform login door clears
   * the same cookie), so this fails closed: no clear, no sign-in.
   */
  async function unbindDistrict(): Promise<boolean> {
    const res = await fetch("/api/platform/switch", { method: "POST" }).catch(() => null);
    if (!res?.ok) {
      setBusy(false);
      setError("Couldn't start the platform sign-in. Try again.");
      return false;
    }
    return true;
  }

  async function continueWithGoogle() {
    setBusy(true);
    setError(null);
    if (!(await unbindDistrict())) return;
    try {
      await signIn("google", { redirectTo: PLATFORM_HOME });
    } catch {
      setBusy(false);
      setError("Could not start Google sign-in. Try again.");
    }
  }

  async function continueWithPassword() {
    if (!password) return;
    setBusy(true);
    setError(null);
    if (!(await unbindDistrict())) return;
    // redirect:false so a wrong password shows inline here instead of bouncing
    // the operator to the login page and losing the district session's context.
    const res = await signIn("credentials", {
      email,
      password,
      redirect: false,
    }).catch(() => null);
    if (!res || res.error) {
      setBusy(false);
      setPassword("");
      setError("That password didn't match. Try again.");
      return;
    }
    // Full load, not router.push: the session cookie changed, and every server
    // component already rendered for the district session has to be re-fetched.
    window.location.href = PLATFORM_HOME;
  }

  return (
    <Dialog
      open={requested}
      onOpenChange={(v) => {
        if (!v && !busy) closeDialog();
      }}
    >
      <DialogContent className="max-w-md p-6 flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle
            className="text-2xl text-primary"
            style={{ fontFamily: "var(--font-display)" }}
          >
            {isReturn ? "Back to platform" : "Switch to platform admin"}
          </DialogTitle>
          <DialogDescription className="text-base">
            {isReturn ? (
              <>
                Couldn&apos;t hand you back to the platform console. Try again —
                your district session is untouched either way.
              </>
            ) : method === "google" ? (
              <>
                Sign in again as <strong>{email}</strong> to open the platform
                console. This replaces your district session — sign in from your
                district&apos;s login page to come back.
              </>
            ) : (
              <>
                Enter the platform admin password for <strong>{email}</strong>.
                This replaces your district session — sign in from your
                district&apos;s login page to come back.
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {method === "password" && (
          <input
            type="password"
            name="platform-admin-password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") continueWithPassword();
            }}
            placeholder="Platform admin password"
            className="w-full px-4 py-3 rounded-xl text-sm"
            style={{
              border: "1px solid var(--border)",
              background: "var(--card)",
              color: "var(--text)",
            }}
          />
        )}

        {error && (
          <p style={{ color: "var(--danger, #dc2626)", fontSize: "0.875rem" }}>
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={closeDialog} disabled={busy}>
            Cancel
          </Button>
          <Button
            loading={busy}
            onClick={
              isReturn
                ? retryReturn
                : method === "google"
                  ? continueWithGoogle
                  : continueWithPassword
            }
            disabled={method === "password" && !password}
          >
            {busy
              ? isReturn
                ? "Returning…"
                : "Signing in…"
              : isReturn
                ? "Try again"
                : method === "google"
                  ? "Continue with Google"
                  : "Continue"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
