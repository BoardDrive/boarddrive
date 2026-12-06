/**
 * /signup — self-serve district signup.
 *
 * Multi-tenant only: a single-tenant deployment IS one district, and a second
 * one appearing inside it makes no sense. 404 rather than a redirect, so the
 * route reveals nothing about how the deployment is configured.
 *
 * "signup" is in RESERVED_PATHS (src/lib/auth-tenant.ts), so no district can
 * claim the slug and shadow this route.
 *
 * ## Why this page carries its own styles
 *
 * Signup is the first screen a district ever sees, and the screen before it is
 * the marketing home page — so it is built from that page's patterns
 * (public/website/assets/site.css): the translucent fixed nav, the uppercase
 * eyebrow over a Manrope headline, the soft-bordered card, the lifting primary
 * button.
 *
 * Those patterns are in turn the APP's — the home page deliberately reuses the
 * product's palette, type and radii ("so the demo's type is identical to the
 * product rather than merely similar"), which is why the rules below reference
 * --primary-900, --text-reading and --surface straight out of globals.css
 * rather than redeclaring a palette. Home page, signup and dashboard are then
 * one continuous surface, and a colour changed in globals.css moves all three.
 *
 * Scoped to `.su-` and rendered only on this route: the layout here (a single
 * centred column under a page-specific nav) belongs to no other screen, and
 * putting it in globals.css would ship it to every one of them.
 */
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { isMultiTenant } from "@/lib/deployment";
import SignupWizard from "./signup-wizard";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = {
  title: "Start free — BoardDrive",
};

export default async function SignupPage() {
  if (!isMultiTenant()) notFound();
  return (
    <div className="su-root">
      <style>{SIGNUP_CSS}</style>
      {/* useSearchParams() inside the wizard needs a boundary to suspend against. */}
      <Suspense fallback={null}>
        <SignupWizard />
      </Suspense>
    </div>
  );
}

/**
 * Every colour, font and shadow below is the app's own token from globals.css.
 * The only literals are the two radii and the nav height, which the home page
 * keeps as --r/--r-lg/--nav-h and the app does not define.
 */
const SIGNUP_CSS = `
.su-root {
  --su-r: 10px;
  --su-r-lg: 16px;
  --su-nav-h: 3.75rem;
  font-family: var(--font-body);
  color: var(--text);
}
.su-root *, .su-root *::before, .su-root *::after { box-sizing: border-box; }

/* #main-content carries pt-14 below 768px to clear the mobile header this route
   does not render (see chromeless-routes.ts). Cancel it, or the fixed nav below
   overlays 3.5rem of dead space instead of sitting at the top of the page. */
@media (max-width: 767px) {
  .su-root { margin-top: -3.5rem; }
}

/* Nav — the home page's, so the header does not change character on the click
   through from Start Free. */
.su-nav {
  position: fixed; inset: 0 0 auto 0; z-index: 50;
  height: var(--su-nav-h); padding: 0 1.75rem;
  display: flex; align-items: center; justify-content: space-between;
  background: rgba(255, 255, 255, 0.85);
  backdrop-filter: saturate(180%) blur(14px);
  -webkit-backdrop-filter: saturate(180%) blur(14px);
  border-bottom: 1px solid var(--border-light);
}
.su-logo {
  display: inline-flex; align-items: center; gap: 0.55rem;
  text-decoration: none; color: var(--primary-900);
  font-family: var(--font-display); font-weight: 800;
  font-size: 1.0625rem; letter-spacing: -0.03em;
}
.su-logo svg { display: block; }

.su-page {
  min-height: 100vh;
  padding: calc(var(--su-nav-h) + 2.5rem) 1.75rem 3rem;
  display: flex; flex-direction: column; justify-content: center;
  background: var(--surface);
}
.su-shell { width: 100%; max-width: 30rem; margin: -100px auto 0; }
.su-shell-wide { max-width: 46rem; }
.su-fade { animation: su-fade-up 0.4s ease both; }
/* The "to" frame is "none", not "translateY(0)" — a lingering identity
   transform still establishes a containing block, and Chromium stops
   rendering the text-input caret inside one. Since the animation holds its
   final frame forever ("both" fill mode), that containing block would
   otherwise never go away, and the autofocused district-name field would
   look unresponsive to typing. */
@keyframes su-fade-up {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) { .su-fade { animation: none; } }

/* .eyebrow + .hero h1 + .hero-sub */
.su-eyebrow {
  font-size: 0.75rem; font-weight: 660;
  text-transform: uppercase; letter-spacing: 0.13em;
  color: var(--primary-700); margin-bottom: 0.85rem;
}
.su-title {
  font-family: var(--font-display);
  font-size: clamp(2rem, 4.2vw, 2.6rem);
  font-weight: 800; letter-spacing: -0.042em; line-height: 1.04;
  color: var(--text); text-wrap: balance;
  margin-bottom: 0.85rem;
}
.su-title .su-accent { color: var(--primary-700); }
.su-lede {
  font-size: 1.0625rem; color: var(--text-reading);
  line-height: 1.62; margin-bottom: 1.75rem;
}

.su-card {
  border-radius: var(--su-r-lg);
  padding: 1.75rem;
  background: var(--card);
  border: 1px solid var(--border-light);
  box-shadow: var(--shadow-sm);
}

.su-label {
  display: block;
  font-size: 0.8125rem; font-weight: 600; color: var(--text-muted);
  letter-spacing: -0.005em; margin-bottom: 0.5rem;
}
.su-input {
  width: 100%; display: block;
  padding: 0.7rem 0.85rem;
  border: 1px solid var(--border); border-radius: var(--su-r);
  font-family: inherit; font-size: 0.9375rem; color: var(--text);
  background: var(--card); outline: none;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}
.su-input::placeholder { color: var(--text-light); }
.su-input:focus { border-color: var(--primary-600); box-shadow: 0 0 0 3px var(--primary-100); }
textarea.su-input { resize: vertical; line-height: 1.6; }

/* Meeting step: calendar on the left, its two fields on the right, so the card
   stays roughly as tall as the calendar instead of stacking to twice that.
   The calendar is fluid (repeat(7, 1fr)), so it takes the narrower column
   happily; align-items:start keeps the fields at the top rather than
   centred against the calendar's height.

   NB: this block lives inside a JS template literal — no backticks. */
.su-meeting-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1.75rem;
  align-items: start;
}
.su-meeting-fields { display: flex; flex-direction: column; gap: 1rem; }
/* A <fieldset>, so reset the browser's border/padding/min-width. Disabled
   until a date is picked; greyed so it reads as "not yet" rather than broken. */
.su-meeting-fields { border: 0; padding: 0; margin: 0; min-width: 0; }
.su-meeting-fields:disabled > div { opacity: 0.45; }
.su-meeting-fields:disabled .su-input,
.su-meeting-fields:disabled .su-option {
  background: var(--surface-container-low); cursor: not-allowed;
}
.su-meeting-fields:disabled .su-option:hover { border-color: var(--border-light); }
.su-meeting-locked {
  margin: 0; padding: 0.6rem 0.8rem;
  border: 1px dashed var(--border); border-radius: var(--su-r);
  font-size: 0.8125rem; color: var(--text-muted);
}

/* Below the two-column width the calendar would be squeezed narrower than its
   own day cells, so fall back to stacking — and drop the shell back to the
   one-question width so the card does not sit wider than its content needs. */
@media (max-width: 40rem) {
  .su-meeting-grid { grid-template-columns: 1fr; gap: 1.25rem; }
  .su-shell-wide { max-width: 30rem; }
}

/* .btn / .btn-primary / .btn-ghost */
.su-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem;
  padding: 0.85rem 1.6rem;
  border-radius: var(--su-r); border: 1px solid transparent;
  font-family: inherit; font-size: 1rem; font-weight: 600;
  letter-spacing: -0.005em; text-decoration: none; cursor: pointer;
  transition: transform 0.18s ease, box-shadow 0.18s ease, background 0.18s ease,
              border-color 0.18s ease, color 0.18s ease;
}
.su-btn-block { width: 100%; }
.su-btn-primary { background: var(--primary-900); color: #fff; box-shadow: var(--shadow-md); }
.su-btn-primary:hover:not(:disabled) { background: var(--primary-800); box-shadow: var(--shadow-lg); transform: translateY(-1px); }
.su-btn-ghost {
  background: var(--card); color: var(--text-secondary);
  border-color: var(--border); box-shadow: var(--shadow-sm);
}
.su-btn-ghost:hover:not(:disabled) { border-color: var(--primary-600); color: var(--primary-900); transform: translateY(-1px); }
.su-btn:active:not(:disabled) { transform: translateY(0); }
.su-btn:disabled {
  background: var(--surface-container-highest); color: var(--text-light);
  border-color: transparent; box-shadow: none; cursor: not-allowed;
}

/* One right-aligned row per step: Back sits beside the primary rather than
   under it, which is where a wizard's controls live on a desktop and saves the
   two full-width rows the card used to spend on them. */
.su-actions {
  display: flex; align-items: center; justify-content: flex-end;
  gap: 0.75rem; margin-top: 1.5rem;
}
.su-back {
  padding: 0.5rem 0.25rem; background: none; border: none; cursor: pointer;
  font-family: inherit; font-size: 0.875rem; font-weight: 500; color: var(--text-muted);
}
.su-back:hover { color: var(--primary-900); }
/* On a phone the primary goes back to full width — a right-aligned button is a
   worse target and reads as secondary. Back stays a link above it. */
@media (max-width: 600px) {
  .su-actions { flex-direction: column-reverse; align-items: stretch; gap: 0.5rem; }
  .su-actions .su-btn { width: 100%; }
}

/* Slug choices */
.su-options { display: flex; flex-direction: column; gap: 0.5rem; }
.su-option {
  display: flex; align-items: center; gap: 0.7rem;
  width: 100%; padding: 0.75rem 0.85rem;
  border: 1px solid var(--border-light); border-radius: var(--su-r);
  background: var(--card); cursor: pointer; text-align: left;
  font-family: inherit; font-size: 0.9375rem; color: var(--text-reading);
  transition: border-color 0.18s ease, background 0.18s ease;
}
.su-option:hover { border-color: var(--primary-400); }
.su-option[aria-checked="true"] {
  border-color: var(--primary-600); background: var(--primary-50); color: var(--text);
}
.su-option-mark {
  width: 16px; height: 16px; flex-shrink: 0; border-radius: 50%;
  border: 1.5px solid var(--border); background: var(--card);
  display: grid; place-items: center;
}
.su-option[aria-checked="true"] .su-option-mark {
  border-color: var(--primary-700);
  box-shadow: inset 0 0 0 4px var(--primary-700);
}
.su-option-host { color: var(--text-light); }
.su-option-slug { font-weight: 600; color: inherit; }

/* Visibility choice on the meeting step — same radios as the web-address step,
   sized down to sit in a column beside the calendar rather than filling the
   card, and with room for a second line naming what each choice means. */
.su-options-tight { gap: 0.4rem; }
.su-options-tight .su-option { padding: 0.55rem 0.7rem; font-size: 0.875rem; }
.su-option-note {
  display: block; margin-top: 0.1rem;
  font-size: 0.78125rem; color: var(--text-light); line-height: 1.35;
}
.su-option[aria-checked="true"] .su-option-note { color: var(--text-muted); }

/* Month calendar (./meeting-calendar.tsx) — the step's only question, so it is
   open rather than hidden behind a field.

   Square cells at the card's full width came out around 59px — a wall of
   numbers. Rather than narrowing the calendar (which left it floating between
   left-aligned copy and right-aligned buttons), the cells keep the card's width
   and lose height: wider than tall, the way a wall calendar is. The month now
   shares its left edge with the paragraph above and its right edge with the
   buttons below, and the card is a third shorter. */
.su-cal-head {
  display: flex; align-items: center; justify-content: space-between;
  margin-bottom: 0.7rem;
}
.su-cal-month {
  font-family: var(--font-display); font-weight: 700;
  font-size: 0.98rem; letter-spacing: -0.015em; color: var(--text);
}
.su-cal-nav { display: flex; gap: 0.25rem; }
.su-cal-nav button {
  width: 30px; height: 30px; display: grid; place-items: center; cursor: pointer;
  background: transparent; border: 1px solid var(--border-light);
  border-radius: 8px; color: var(--text-muted); font-size: 0.9rem; line-height: 1;
  transition: border-color 0.15s ease, color 0.15s ease;
}
.su-cal-nav button:hover:not(:disabled) { border-color: var(--primary-600); color: var(--primary-900); }
.su-cal-nav button:disabled { opacity: 0.35; cursor: not-allowed; }
.su-cal-dow { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; margin-bottom: 0.3rem; }
.su-cal-dow span {
  text-align: center; font-size: 0.68rem; font-weight: 600; letter-spacing: 0.06em;
  text-transform: uppercase; color: var(--text-light); padding: 0.3rem 0;
}
.su-cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; }
.su-cal-day {
  height: 38px; display: grid; place-items: center; cursor: pointer;
  border: 1px solid transparent; border-radius: 8px; background: transparent;
  font-family: inherit; font-size: 0.8125rem; font-weight: 500;
  font-variant-numeric: tabular-nums; color: var(--text);
  transition: background 0.13s ease, color 0.13s ease;
}
.su-cal-day:hover:not(:disabled):not(.is-selected) { background: var(--surface-container-low); }
.su-cal-day:disabled { color: var(--border); cursor: default; }
.su-cal-blank { visibility: hidden; }
/* Today gets no styling. A ring on it read as "already chosen" and people
   moved on without picking a date; past days being disabled is marker enough. */
.su-cal-day.is-selected { background: var(--primary-900); color: #fff; font-weight: 600; box-shadow: none; }
.su-cal-day:focus-visible { outline: 2px solid var(--primary-600); outline-offset: 1px; }


.su-hint { font-size: 0.875rem; line-height: 1.6; margin-top: 0.5rem; color: var(--text-reading); }
.su-hint-ok { color: var(--accent-600); font-weight: 500; }
.su-hint-bad { color: var(--private); font-weight: 500; }

.su-notice {
  padding: 0.85rem 1rem; margin-bottom: 1.25rem;
  border-radius: var(--su-r); border: 1px solid var(--primary-200);
  background: var(--primary-50);
  font-size: 0.9375rem; line-height: 1.6; color: var(--text-reading);
}
.su-notice-bad { border-color: #fecdd3; background: var(--private-bg); color: var(--private); }
.su-notice strong { color: inherit; font-weight: 660; }

.su-foot {
  margin-top: 1.25rem; text-align: center;
  font-size: 0.8125rem; color: var(--text-light);
}

.su-divider { margin-top: 1.5rem; padding-top: 1.5rem; border-top: 1px solid var(--border-light); }

/* Provisioning */
.su-working { text-align: center; }
.su-working-num {
  width: 52px; height: 52px; margin: 0 auto 1.15rem;
  border-radius: var(--su-r); display: grid; place-items: center;
  background: var(--primary-100); color: var(--primary-800);
  font-family: var(--font-display); font-size: 1.5rem; font-weight: 800;
  letter-spacing: -0.03em;
}
.su-bar {
  height: 4px; border-radius: 999px; overflow: hidden;
  background: var(--surface-container-highest); margin-bottom: 1.15rem;
}
.su-bar span {
  display: block; height: 100%; width: 40%; border-radius: 999px;
  background: var(--primary-700); animation: su-slide 1.4s ease-in-out infinite;
}
@keyframes su-slide {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(350%); }
}
@media (prefers-reduced-motion: reduce) { .su-bar span { animation: none; width: 100%; } }

@media (max-width: 600px) {
  .su-card { padding: 1.35rem 1.15rem; }
  .su-nav, .su-page { padding-left: 1.25rem; padding-right: 1.25rem; }
}
`;
