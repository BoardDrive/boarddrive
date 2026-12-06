"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function BillingTabs() {
  const pathname = usePathname();
  const tabs = [
    { href: "/platform/billing/stripe", label: "Stripe" },
    { href: "/platform/billing/ai-usage", label: "AI Usage" },
    { href: "/platform/billing/db-usage", label: "DB Usage" },
  ];
  return (
    <div className="flex gap-1 mb-8 border-b" style={{ borderColor: "var(--border-light)" }}>
      {tabs.map((t) => {
        const active = pathname === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            className="px-4 py-2.5 font-medium transition-colors -mb-px"
            style={{
              fontSize: "0.9375rem",
              color: active ? "var(--primary-900)" : "var(--text-muted)",
              borderBottom: `2px solid ${active ? "var(--primary-900)" : "transparent"}`,
            }}
          >
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
