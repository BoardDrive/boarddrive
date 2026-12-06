"use client";

/**
 * Client-safe pro exports — no server-only dependencies (no next/headers, no DB).
 *
 * Use this barrel in "use client" components instead of "@/ee".
 *
 * Because this is a barrel, importing ANY symbol from it pulls in every module
 * it re-exports. That matters for MinutesModePanel — see below.
 */

import dynamic from "next/dynamic";

// ── AI provider configuration (static — safe to import in client components) ──
export { AI_PROVIDER_DEFAULTS } from "./ai/provider-defaults";
export type { AIProvider } from "./ai/provider-defaults";

// ── Agenda search (client-only UI) ──
export { AgendaSearchBar } from "./agenda-search";

// ── Minutes Mode (client-only UI) ──
/**
 * Lazy, not a plain re-export. MinutesModePanel reaches TipTap + ProseMirror
 * (~126 kB gzipped) through RichTextEditor, and a barrel has no tree-shaking
 * for a caller that wants a different symbol: /meetings/[id]/edit imports
 * AgendaSearchBar, and /admin/settings/ai and /platform/settings/pro import a
 * constants object, yet all three were paying for the minutes editor.
 *
 * Callers keep the same symbol name and the same "null in the OSS build"
 * contract, so nothing about how this is consumed changes.
 */
export const MinutesModePanel = dynamic(
  () => import("./minutes-mode").then((m) => m.MinutesModePanel),
  { ssr: false },
);

/**
 * Type-only, so it costs the caller nothing at runtime — the viewer owns the
 * dock preference (the panel is a flex sibling, so only the parent can order
 * it) and needs the vocabulary without pulling the module in.
 */
export type { MinutesDock, MinutesPanelControl } from "./minutes-mode";

/**
 * A direct (not lazy) re-export, and pointed at ./minutes-mode/prefetch rather
 * than ./minutes-mode on purpose: the viewer calls this to start the panel's
 * data request while the panel's own chunk is still downloading, so it has to
 * be reachable WITHOUT pulling that chunk in. Routing it through the panel's
 * module would defeat the lazy import above. The module itself is a fetch and
 * a promise slot — no React, no editor.
 */
export {
  prefetchMinutesMode,
  clearMinutesModePrefetch,
} from "./minutes-mode/prefetch";
export type { MinutesModeData } from "./minutes-mode/prefetch";

// ── Four-tier minutes narratives (types only) ───────────────────────────────
//
// The picker and renderers themselves are used only inside src/ee, so only
// their types cross the barrel.
export type { TierPickerProps } from "./minutes/tier-picker";
export type { Tier, Narratives, DiscussionEvent, RenderedBlock } from "./minutes/tiers";

// ── Billing (Stripe) ────────────────────────────────────────────────────────
// Client-side twin of `BILLING_AVAILABLE` in the server barrel. The settings
// nav is a client component, so it cannot ask the server barrel whether this
// build ships billing — without this it would render a Billing link straight
// to a 501 in the OSS build.
export const BILLING_AVAILABLE = true;
