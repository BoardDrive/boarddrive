"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

/**
 * The interstitial's "Sign in" link. It is a plain anchor on purpose (the
 * redemption chain is a hard navigation of redirects), but the token behind it
 * is single-use: a second click while the first is still in flight can spend
 * it twice and land on "already used". The first click goes through; later
 * ones are swallowed, and the link says it is working.
 */
export function SignInLink({ href }: { href: string }) {
  const [busy, setBusy] = useState(false);
  const clickedRef = useRef(false);

  // Back from the callback restores this page from the bfcache with the link
  // still locked (the token itself may be spent by then, but that page says so).
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      clickedRef.current = false;
      setBusy(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  return (
    <a
      href={href}
      aria-busy={busy}
      aria-disabled={busy || undefined}
      onClick={(e) => {
        if (clickedRef.current) {
          e.preventDefault();
          return;
        }
        clickedRef.current = true;
        setBusy(true);
      }}
      className="mt-6 w-full flex items-center justify-center gap-2 px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg cursor-pointer"
      style={{
        background: "var(--primary-900)",
        color: "#fff",
        fontSize: "0.9375rem",
        opacity: busy ? 0.8 : undefined,
      }}
    >
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {busy ? "Signing in…" : "Sign in"}
    </a>
  );
}
