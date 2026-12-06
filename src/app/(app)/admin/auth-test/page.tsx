"use client";

import { useState } from "react";
import { useRole } from "@/lib/role-context";

export default function AuthTestPage() {
  const { role, tenantSlug, user } = useRole();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  if (role !== "SUPERUSER") {
    return <p className="p-6">Superusers only.</p>;
  }

  async function send(malformed: boolean) {
    setBusy(true);
    setStatus("");
    try {
      const res = await fetch(
        `${prefix}/api/admin/auth-test/send-self-link${malformed ? "?malformed=1" : ""}`,
        { method: "POST" }
      );
      const data = await res.json().catch(() => ({}));
      setStatus(res.ok ? `Sent to ${data.email}` : data.error || "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-6 flex flex-col gap-4 max-w-xl">
      <h1 className="text-xl font-semibold">Sign-in logging test</h1>
      <p>
        Emails a real sign-in link to your own address{user?.email ? ` (${user.email})` : ""}.
      </p>
      <div className="flex gap-3">
        <button disabled={busy} onClick={() => send(false)} className="px-4 py-2 rounded-md border">
          Send me a sign-in link
        </button>
        <button disabled={busy} onClick={() => send(true)} className="px-4 py-2 rounded-md border">
          Send me a malformed link
        </button>
      </div>
      {status && <p role="status">{status}</p>}
    </div>
  );
}
