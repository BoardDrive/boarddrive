"use client";

import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from "@/lib/passwords";
import { useAsyncAction } from "@/lib/use-async-action";

/**
 * Change your own password (account menu → Change password), and the prompt a
 * person sees after an admin set one for them (`forced`: it cannot be
 * dismissed, and the only other way out is signing out).
 *
 * Changing it ends every session the account has, this one included
 * (`passwordChangedAt`), so on success it signs straight back in with the new
 * password and reloads. If that sign-in fails the page goes to the login form.
 */
export default function ChangePasswordDialog({
  prefix,
  tenantSlug,
  forced = false,
  onClose,
  onSignOut,
}: {
  /** "/{slug}" or "" — the API prefix for this district. */
  prefix: string;
  tenantSlug: string | null;
  forced?: boolean;
  onClose: () => void;
  /** Offered in the forced prompt, which has no Cancel. */
  onSignOut?: () => void;
}) {
  // null while asking whether this account has a password at all.
  const [hasPassword, setHasPassword] = useState<boolean | null>(forced ? true : null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (forced) return;
    let live = true;
    fetch(`${prefix}/api/account/password`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live) setHasPassword(!!d?.hasPassword); })
      .catch(() => { if (live) setHasPassword(false); });
    return () => { live = false; };
  }, [forced, prefix]);

  const save = useAsyncAction(async () => {
    const res = await fetch(`${prefix}/api/account/password`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: current, newPassword: next }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Couldn't change your password.");
    // This session ended with the change; start the next one.
    const signedIn = await signIn("credentials", {
      email: data.email,
      password: next,
      tenantSlug: tenantSlug ?? "",
      redirect: false,
    }).catch(() => null);
    window.location.href = signedIn && !signedIn.error ? window.location.href : `${prefix}/login`;
  }, { fallbackMessage: "Couldn't change your password." });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (save.pending) return;
    const problem = newPasswordProblem(next);
    if (!current) return setFormError("Enter your current password.");
    if (problem) return setFormError(problem);
    if (next !== confirm) return setFormError("The new passwords don't match.");
    setFormError(null);
    void save.run();
  }

  const error = formError ?? save.error;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !forced && !save.pending) onClose();
      }}
    >
      {/* This repo's DialogContent carries no padding of its own. */}
      <DialogContent
        className="max-w-md p-6 flex flex-col gap-4"
        onEscapeKeyDown={(e) => { if (forced) e.preventDefault(); }}
        onPointerDownOutside={(e) => { if (forced) e.preventDefault(); }}
      >
        <DialogHeader>
          <DialogTitle>{forced ? "Choose your own password" : "Change password"}</DialogTitle>
          <DialogDescription>
            {forced
              ? "Someone else set the password you signed in with. Choose one only you know to keep going."
              : "You'll stay signed in here. Every other device is signed out."}
          </DialogDescription>
        </DialogHeader>

        {hasPassword === null ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : !hasPassword ? (
          <>
            <p className="text-sm">
              You sign in with Google or an emailed link, so there is no password to change.
            </p>
            <DialogFooter>
              <Button onClick={onClose}>Close</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pw-current">
                {forced ? "Password you signed in with" : "Current password"}
              </Label>
              <Input id="pw-current" type="password" autoComplete="current-password" autoFocus
                value={current} onChange={(e) => setCurrent(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pw-new">New password</Label>
              <Input id="pw-new" type="password" autoComplete="new-password"
                placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                value={next} onChange={(e) => setNext(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pw-confirm">New password again</Label>
              <Input id="pw-confirm" type="password" autoComplete="new-password"
                value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </div>
            {error && <p className="text-sm" role="alert" style={{ color: "var(--danger)" }}>{error}</p>}
            <DialogFooter className="gap-2">
              {forced
                ? onSignOut && (
                    <Button type="button" variant="outline" onClick={onSignOut} disabled={save.pending}>
                      Sign out
                    </Button>
                  )
                : (
                    <Button type="button" variant="outline" onClick={onClose} disabled={save.pending}>
                      Cancel
                    </Button>
                  )}
              <Button type="submit" loading={save.pending}>Change password</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
