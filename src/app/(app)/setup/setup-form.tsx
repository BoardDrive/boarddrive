"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAsyncAction } from "@/lib/use-async-action";

const MIN_PASSWORD = 12;

export default function SetupForm({
  defaultSlug,
  passwordLogin,
}: {
  defaultSlug: string | null;
  passwordLogin: boolean;
}) {
  const [fields, setFields] = useState({
    setupPassword: "",
    districtName: "",
    name: "",
    email: "",
    password: "",
    confirm: "",
  });
  const [mismatch, setMismatch] = useState(false);
  const [loginUrl, setLoginUrl] = useState<string | null>(null);

  const set = (key: keyof typeof fields) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setFields((f) => ({ ...f, [key]: e.target.value }));

  const submit = useAsyncAction(async () => {
    const res = await fetch("/api/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        setupPassword: fields.setupPassword,
        districtName: fields.districtName,
        name: fields.name,
        email: fields.email,
        password: fields.password,
      }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(json?.error ?? "Setup failed");
    setLoginUrl(json.loginUrl);
  });

  if (loginUrl) {
    return (
      <Shell>
        <h1 className="text-xl font-semibold" style={{ color: "var(--text)" }}>
          Your district is ready
        </h1>
        <p style={{ color: "var(--text-muted)" }}>
          Sign in with <strong>{fields.email.trim()}</strong> and the password you just chose. You are the
          district&apos;s superuser: add your board and staff from Settings → Users.
        </p>
        {!passwordLogin && (
          <p style={{ color: "var(--warning, #b45309)" }}>
            Password sign-in is off on this deployment (PASSWORD_LOGIN_ENABLED). Set it to true, or set up
            Google sign-in, before you sign in.
          </p>
        )}
        <a href={loginUrl}>
          <Button className="w-full">Go to sign-in</Button>
        </a>
      </Shell>
    );
  }

  return (
    <Shell>
      <div>
        <h1 className="text-xl font-semibold" style={{ color: "var(--text)" }}>
          Set up BoardDrive
        </h1>
        <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          This creates your district and your own account. It takes about a minute, and this page closes for
          good once it is done.
        </p>
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (fields.password !== fields.confirm) {
            setMismatch(true);
            return;
          }
          setMismatch(false);
          void submit.run();
        }}
      >
        <Field id="setupPassword" label="Setup password" hint="The PLATFORM_ADMIN_PASSWORD you entered when you deployed.">
          <Input id="setupPassword" type="password" required autoComplete="off" value={fields.setupPassword} onChange={set("setupPassword")} />
        </Field>
        <Field
          id="districtName"
          label="District name"
          hint={defaultSlug ? `Your district's address will end in /${defaultSlug}.` : undefined}
        >
          <Input id="districtName" required placeholder="Lincoln Unified School District" value={fields.districtName} onChange={set("districtName")} />
        </Field>
        <Field id="name" label="Your name">
          <Input id="name" required autoComplete="name" value={fields.name} onChange={set("name")} />
        </Field>
        <Field id="email" label="Your email" hint="The same address as PLATFORM_ADMIN_EMAIL: that is what lets you open the installation's own settings from your account menu.">
          <Input id="email" type="email" required autoComplete="email" value={fields.email} onChange={set("email")} />
        </Field>
        <Field id="password" label="Choose a password" hint={`At least ${MIN_PASSWORD} characters. This is your own sign-in, separate from the setup password.`}>
          <Input id="password" type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" value={fields.password} onChange={set("password")} />
        </Field>
        <Field id="confirm" label="Type it again">
          <Input id="confirm" type="password" required autoComplete="new-password" value={fields.confirm} onChange={set("confirm")} />
        </Field>
        {(mismatch || submit.error) && (
          <p role="alert" className="text-sm" style={{ color: "var(--danger)" }}>
            {mismatch ? "The two passwords do not match." : submit.error}
          </p>
        )}
        <Button type="submit" loading={submit.pending}>
          {submit.pending ? "Creating your district…" : "Create my district"}
        </Button>
      </form>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-[80vh] flex items-center justify-center px-4 py-10" style={{ background: "var(--surface-warm)" }}>
      <div
        className="w-full max-w-md rounded-2xl p-8 flex flex-col gap-5"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-lg)" }}
      >
        {children}
      </div>
    </div>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && (
        <span className="text-xs" style={{ color: "var(--text-muted)" }}>
          {hint}
        </span>
      )}
    </div>
  );
}
