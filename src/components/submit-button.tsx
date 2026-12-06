"use client";

import type { ButtonHTMLAttributes } from "react";
import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";

/**
 * A submit button that knows when its form is submitting.
 *
 * Forms whose `action` is a server action (the login page's) give the browser
 * nothing to show while the action runs — no route change has started, so the
 * top progress bar stays idle, and a plain `<button>` neither dims nor blocks a
 * second click. `useFormStatus` is how a button inside the form finds out, so
 * this one spins, disables itself, and swaps its label for `pendingLabel`.
 *
 * It renders a bare `<button>` and forwards `className`/`style`, so it drops
 * into an existing hand-styled button without changing how it looks at rest.
 * It must be rendered inside the `<form>` it submits.
 */
export function SubmitButton({
  children,
  pendingLabel,
  disabled,
  className,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  /** Shown instead of the children while submitting ("Sending…"). */
  pendingLabel?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      {...props}
      type="submit"
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      className={`${className ?? ""}${pending ? " opacity-80 cursor-wait" : ""}`}
    >
      {pending ? (
        <span className="inline-flex items-center justify-center gap-2">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          {pendingLabel ?? children}
        </span>
      ) : (
        children
      )}
    </button>
  );
}
