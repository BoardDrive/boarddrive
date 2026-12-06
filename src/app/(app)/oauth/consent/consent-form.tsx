"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * The consent page's Allow / Cancel form. It stays a native POST (the route
 * answers with a redirect off-site), so what this adds is only feedback and a
 * double-submit guard: a native POST is not tracked by useFormStatus, and a
 * second click on Allow would mint a second authorization code.
 *
 * The buttons are disabled in a `setTimeout`, not in the submit handler: the
 * browser builds the form data after the submit event, and a disabled
 * submitter is left out of it, which would drop `decision` from the payload.
 */
export function ConsentForm({
  action,
  fields,
}: {
  action: string;
  fields: [string, string][];
}) {
  const [sending, setSending] = useState<"allow" | "deny" | null>(null);
  const sentRef = useRef(false);

  // Back from the assistant's redirect restores this page from the bfcache with
  // the buttons still locked.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      sentRef.current = false;
      setSending(null);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  return (
    <form
      method="post"
      action={action}
      className="flex justify-end gap-2"
      onSubmit={(e) => {
        if (sentRef.current) {
          e.preventDefault();
          return;
        }
        sentRef.current = true;
        const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const decision = submitter?.value === "deny" ? "deny" : "allow";
        setTimeout(() => setSending(decision), 0);
      }}
    >
      {fields.map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <Button
        type="submit"
        name="decision"
        value="deny"
        variant="outline"
        loading={sending === "deny"}
        disabled={sending !== null}
      >
        Cancel
      </Button>
      <Button
        type="submit"
        name="decision"
        value="allow"
        loading={sending === "allow"}
        disabled={sending !== null}
      >
        Allow
      </Button>
    </form>
  );
}
