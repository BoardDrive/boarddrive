"use client";

/**
 * TranslatePageControl — a visible, on-page language selector that translates
 * the current page in-place via Google Translate's embedded website widget
 * (the same mechanism many school-district CMSes ship).
 *
 * How it works:
 *  - `bootstrapGoogleTranslate()` injects the Google element script, a hidden
 *    `#google_translate_element` container, and a `<style>` block that hides
 *    Google's own banner/tooltip chrome. The container lives OUTSIDE the React
 *    tree (created imperatively on document.body) so React's reconciler never
 *    fights the nodes Google mutates.
 *  - Picking a language sets the `googtrans` cookie (so the choice persists as
 *    the visitor navigates between agenda/archive pages) and drives the hidden
 *    `.goog-te-combo` select that Google renders.
 *  - Restoring English clears the cookie across EVERY domain scope and reloads.
 *    Google sets its own `googtrans` cookie (sometimes on the registrable
 *    domain, not just the exact host) when it translates, so a scoped clear
 *    leaves a stale cookie behind and the page snaps back to the last language
 *    after reload. `clearGoogTransCookie()` therefore wipes host-only + every
 *    parent-domain scope.
 *
 * The language menu is rendered through a portal with fixed positioning so it
 * can never be clipped or stack-trapped by an ancestor's overflow/transform
 * (the archive header lives inside an animated container, which was hiding the
 * in-flow dropdown entirely).
 *
 * Scope: intentionally mounted only on the public-facing archive and agenda
 * viewer pages — not globally — so it stays off the editor/admin surfaces where
 * React re-renders are frequent enough to collide with Google's DOM rewriting.
 *
 * Note on flags: emoji flags render on macOS/iOS/Android/ChromeOS but Windows
 * desktop shows the two-letter code instead (a Windows font limitation, not a
 * bug we can style around). So instead of emoji we render small inline SVG
 * flags (see FLAG_SVGS / FlagIcon below), which look identical on every OS.
 * The `flag` emoji field on each language is kept only as a fallback for any
 * code that doesn't have an SVG yet. A national flag is only a rough proxy for
 * a language — easy to change in LANGUAGES / FLAG_SVGS below.
 */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Check, Loader2 } from "lucide-react";

type Language = { code: string; name: string; flag: string };

// Curated set covering the languages most common in Illinois school
// communities. `code` values are the ISO codes Google Translate expects;
// leaving `includedLanguages` unset on the widget keeps every code valid.
const LANGUAGES: Language[] = [
  { code: "en", name: "English", flag: "🇺🇸" },
  { code: "es", name: "Español", flag: "🇲🇽" },
  { code: "pl", name: "Polski", flag: "🇵🇱" },
  { code: "zh-CN", name: "中文 (简体)", flag: "🇨🇳" },
  { code: "ar", name: "العربية", flag: "🇸🇦" },
  { code: "vi", name: "Tiếng Việt", flag: "🇻🇳" },
  { code: "ko", name: "한국어", flag: "🇰🇷" },
  { code: "tl", name: "Tagalog", flag: "🇵🇭" },
  { code: "hi", name: "हिन्दी", flag: "🇮🇳" },
  { code: "ur", name: "اردو", flag: "🇵🇰" },
  { code: "ru", name: "Русский", flag: "🇷🇺" },
  { code: "fr", name: "Français", flag: "🇫🇷" },
];

/** Points string for a 5-pointed star centered at (cx,cy) with outer radius r. */
function star(cx: number, cy: number, r: number, rot = 0): string {
  const inner = r * 0.382;
  let p = "";
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 === 0 ? r : inner;
    const a = (Math.PI / 180) * (i * 36 - 90 + rot);
    p += `${(cx + rr * Math.cos(a)).toFixed(2)},${(cy + rr * Math.sin(a)).toFixed(2)} `;
  }
  return p.trim();
}

/**
 * Inline SVG flags, keyed by language code. Drawn on a 24×16 (3:2) canvas so
 * they render crisply at any size and identically on Windows, where emoji
 * flags collapse to two-letter codes. Simplified but recognizable — a small
 * on-page picker, not a vexillology reference. Codes without an entry here
 * fall back to the emoji `flag` from LANGUAGES.
 */
const FLAG_SVGS: Record<string, React.ReactNode> = {
  // United States — 13 stripes, blue canton with a scatter of stars.
  en: (
    <>
      <rect width="24" height="16" fill="#b22234" />
      {[1, 3, 5, 7, 9, 11].map((i) => (
        <rect key={i} y={(i * 16) / 13} width="24" height={16 / 13} fill="#fff" />
      ))}
      <rect width="9.6" height={(7 * 16) / 13} fill="#3c3b6e" />
      {[1.6, 3.9, 6.2, 8].flatMap((x, xi) =>
        [1.7, 4.3, 6.9].map((y, yi) => (
          <circle key={`${xi}-${yi}`} cx={x} cy={y} r="0.5" fill="#fff" />
        )),
      )}
    </>
  ),
  // Mexico — green/white/red tricolor with a hint of the central emblem.
  es: (
    <>
      <rect width="8" height="16" fill="#006847" />
      <rect x="8" width="8" height="16" fill="#fff" />
      <rect x="16" width="8" height="16" fill="#ce1126" />
      <circle cx="12" cy="8" r="1.9" fill="none" stroke="#8c6239" strokeWidth="0.8" />
    </>
  ),
  // Poland — white over red.
  pl: (
    <>
      <rect width="24" height="16" fill="#fff" />
      <rect y="8" width="24" height="8" fill="#dc143c" />
    </>
  ),
  // China — red field, one large and four small stars.
  "zh-CN": (
    <>
      <rect width="24" height="16" fill="#ee1c25" />
      <polygon points={star(4, 4, 2.6)} fill="#ffde00" />
      {[
        [8.2, 1.6, -10],
        [9.8, 3.3, 20],
        [9.8, 5.6, -20],
        [8.2, 7.4, 10],
      ].map(([x, y, rot], i) => (
        <polygon key={i} points={star(x, y, 0.9, rot)} fill="#ffde00" />
      ))}
    </>
  ),
  // Saudi Arabia — green field with a simplified white band (shahada) + sword.
  ar: (
    <>
      <rect width="24" height="16" fill="#006c35" />
      <rect x="4" y="6" width="16" height="1.4" rx="0.6" fill="#fff" />
      <rect x="4" y="9" width="13" height="1" rx="0.5" fill="#fff" />
      <polygon points="4,10.6 17,10.6 15.5,11.6 4,11.6" fill="#fff" />
    </>
  ),
  // Vietnam — red field, central yellow star.
  vi: (
    <>
      <rect width="24" height="16" fill="#da251d" />
      <polygon points={star(12, 8, 4.2)} fill="#ffff00" />
    </>
  ),
  // South Korea — taegeuk over four simplified trigrams.
  ko: (
    <>
      <rect width="24" height="16" fill="#fff" />
      <path d="M12 4.5A3.5 3.5 0 0 1 12 11.5A3.5 3.5 0 0 0 12 4.5Z" fill="#cd2e3a" />
      <path d="M12 4.5A3.5 3.5 0 0 0 12 11.5A3.5 3.5 0 0 1 12 4.5Z" fill="#0047a0" />
      {[
        [4, 3],
        [4, 11],
        [18, 3],
        [18, 11],
      ].map(([x, y], i) => (
        <rect key={i} x={x} y={y} width="2" height="2" fill="#111" />
      ))}
    </>
  ),
  // Philippines — blue/red with white hoist triangle, yellow sun.
  tl: (
    <>
      <rect width="24" height="8" fill="#0038a8" />
      <rect y="8" width="24" height="8" fill="#ce1126" />
      <polygon points="0,0 12,8 0,16" fill="#fff" />
      <polygon points={star(4, 8, 1.7)} fill="#fcd116" />
      <circle cx="1.6" cy="2" r="0.5" fill="#fcd116" />
      <circle cx="1.6" cy="14" r="0.5" fill="#fcd116" />
      <circle cx="7.2" cy="8" r="0.5" fill="#fcd116" />
    </>
  ),
  // India — saffron/white/green with a navy chakra.
  hi: (
    <>
      <rect width="24" height="5.33" fill="#ff9933" />
      <rect y="5.33" width="24" height="5.34" fill="#fff" />
      <rect y="10.67" width="24" height="5.33" fill="#138808" />
      <circle cx="12" cy="8" r="2" fill="none" stroke="#000080" strokeWidth="0.5" />
      <circle cx="12" cy="8" r="0.4" fill="#000080" />
    </>
  ),
  // Pakistan — green field with white hoist bar, crescent + star.
  ur: (
    <>
      <rect width="24" height="16" fill="#01411c" />
      <rect width="6" height="16" fill="#fff" />
      <circle cx="15" cy="8" r="3.4" fill="#fff" />
      <circle cx="16.3" cy="8" r="2.9" fill="#01411c" />
      <polygon points={star(18.4, 6.4, 1.5, 20)} fill="#fff" />
    </>
  ),
  // Russia — white/blue/red.
  ru: (
    <>
      <rect width="24" height="16" fill="#fff" />
      <rect y="5.33" width="24" height="5.34" fill="#0039a6" />
      <rect y="10.67" width="24" height="5.33" fill="#d52b1e" />
    </>
  ),
  // France — blue/white/red.
  fr: (
    <>
      <rect width="24" height="16" fill="#fff" />
      <rect width="8" height="16" fill="#0055a4" />
      <rect x="16" width="8" height="16" fill="#ef4135" />
    </>
  ),
};

/**
 * Render a language's flag: crisp inline SVG when we have one, otherwise the
 * emoji fallback (which shows a two-letter code on Windows, but still works
 * everywhere else). Decorative — the language name carries the meaning.
 */
function FlagIcon({ code, emoji }: { code: string; emoji: string }) {
  const svg = FLAG_SVGS[code];
  if (!svg) {
    return (
      <span aria-hidden className="text-base leading-none">
        {emoji}
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className="inline-block w-[18px] h-3 shrink-0 overflow-hidden rounded-[2px] ring-1 ring-black/10"
    >
      <svg viewBox="0 0 24 16" className="block w-full h-full">
        {svg}
      </svg>
    </span>
  );
}

const CONTAINER_ID = "google_translate_element";
const SCRIPT_ID = "google-translate-script";

interface GoogleTranslateApi {
  translate?: {
    TranslateElement?: new (
      options: { pageLanguage: string; autoDisplay?: boolean },
      containerId: string,
    ) => void;
  };
}

declare global {
  interface Window {
    // `window.google` is declared elsewhere (Drive Picker) with a different
    // shape, so it can't be augmented here — read the translate API via a cast.
    googleTranslateElementInit?: () => void;
    __gtInited?: boolean;
  }
}

/** Access the Google Translate global without colliding with the Picker's `window.google` type. */
function getTranslateGoogle(): GoogleTranslateApi | undefined {
  return (window as unknown as { google?: GoogleTranslateApi }).google;
}

/** Every domain scope a `googtrans` cookie might have been set on. */
function cookieDomainScopes(): string[] {
  const host = window.location.hostname;
  const scopes: string[] = [""]; // host-only (no domain attribute)
  const parts = host.split(".");
  // a.b.example.com -> example.com, .example.com, b.example.com, .b.example.com, ...
  for (let i = 0; i < parts.length - 1; i++) {
    const d = parts.slice(i).join(".");
    scopes.push(d, `.${d}`);
  }
  return scopes;
}

/** Read the currently-active language out of the googtrans cookie. */
function readCurrentLang(): string {
  const m = document.cookie.match(/(?:^|;\s*)googtrans=\/[^/]+\/([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "en";
}

/** Delete the googtrans cookie on host-only AND every parent-domain scope. */
function clearGoogTransCookie() {
  const expire = "expires=Thu, 01 Jan 1970 00:00:00 GMT";
  for (const d of cookieDomainScopes()) {
    const domain = d ? `;domain=${d}` : "";
    document.cookie = `googtrans=;path=/;${expire}${domain}`;
  }
}

/** Persist the target language in the googtrans cookie. */
function setGoogTransCookie(code: string) {
  const host = window.location.hostname;
  const val = `/en/${code}`;
  document.cookie = `googtrans=${val};path=/`;
  document.cookie = `googtrans=${val};path=/;domain=.${host}`;
}

/**
 * Give Google's injected `.goog-te-combo` <select> an accessible name.
 * Google renders it with no label, which accessibility scanners flag as a
 * "missing form label" error even though the widget lives in a hidden
 * container. The select is injected asynchronously after the gadget script
 * runs, so retry briefly until it appears.
 */
function labelGoogTeCombo(attempt = 0) {
  const combo = document.querySelector<HTMLSelectElement>(".goog-te-combo");
  if (combo) {
    combo.setAttribute("aria-label", "Select language");
    combo.setAttribute("title", "Select language");
    return;
  }
  if (attempt < 20) {
    window.setTimeout(() => labelGoogTeCombo(attempt + 1), 250);
  }
}

/** Form-field names Google's translation-voting form injects (sl=source lang,
 * tl=target lang, query=source text, gtrans=translation, vote=rating). These
 * are what a11y scanners flag as unlabeled / missing autocomplete purpose. */
const GOOGLE_VOTE_FIELD_NAMES = ["sl", "tl", "query", "gtrans", "vote"];

/**
 * Rip Google's auxiliary translation UI out of the document. Two distinct
 * kinds of artifact, both of which a11y scanners flag:
 *
 *  1. Cross-origin helper iframes (banner / menu / balloon frames). CSS
 *     `display: none` hides them visually but not from a scanner that inspects
 *     every frame's own DOM. An earlier version of this function removed
 *     these outright to get them out of scanner reach — but the banner frame
 *     isn't just cosmetic chrome: Google's script keeps using it as part of
 *     the actual translation flow after inserting it, and deleting it out
 *     from under that script is a well-documented way to silently break
 *     translation (every guide on hiding this widget says hide-with-CSS,
 *     never delete). `aria-hidden` on an <iframe> excludes its whole embedded
 *     accessibility tree at the browser-engine level — including cross-origin
 *     content — so it satisfies the same scanner without touching the node
 *     Google is still driving.
 *  2. Same-origin feedback elements Google injects directly into OUR document
 *     as plain <div>s — chiefly the translation-voting tooltip `#goog-gt-tt`,
 *     which contains a hidden form whose fields (sl, tl, query, gtrans, vote)
 *     have no labels or autocomplete purpose. This is Google's optional
 *     "rate this translation" hover tooltip, not part of the translation
 *     pipeline itself, so it's safe to remove outright — and needs to be,
 *     since (being same-origin, unlike the iframes above) a scanner can read
 *     its field names directly out of our own DOM regardless of aria-hidden.
 *
 * The main gadget (`.goog-te-combo` inside #google_translate_element) drives
 * the actual translation and is deliberately left alone.
 */
function stripGoogleArtifacts() {
  // (1) Cross-origin helper iframes — neutralized in place, not removed.
  document
    .querySelectorAll<HTMLIFrameElement>(
      'iframe.skiptranslate, iframe.goog-te-banner-frame, iframe.goog-te-balloon-frame, iframe.goog-te-menu-frame, iframe#goog-gt-tt, iframe[src*="translate.google"]',
    )
    .forEach((el) => {
      el.setAttribute("aria-hidden", "true");
      el.tabIndex = -1;
    });

  // (2a) Same-origin feedback/tooltip containers injected as plain <div>s.
  document
    .querySelectorAll<HTMLElement>("#goog-gt-tt, .goog-te-balloon-frame, .goog-tooltip")
    .forEach((el) => el.remove());

  // (2b) Belt-and-suspenders: any stray voting field still present, in case
  // Google nests the form in a differently-named container. Scope removal to
  // Google's own markers so the app's fields (and the .goog-te-combo select we
  // drive) are never touched.
  const selector = GOOGLE_VOTE_FIELD_NAMES.map((n) => `[name="${n}"]`).join(", ");
  document.querySelectorAll<HTMLElement>(selector).forEach((field) => {
    if (field.closest(`#${CONTAINER_ID}`)) return; // never our own gadget/combo
    const googleRoot = field.closest<HTMLElement>(
      '#goog-gt-tt, .skiptranslate, [id^="goog"], [class^="goog"]',
    );
    if (googleRoot) googleRoot.remove();
  });
}

/**
 * Watch for Google re-injecting those artifacts (e.g. after a translation) and
 * remove them on sight. Google always appends them as direct children of
 * <body>, so a shallow (non-subtree) observer catches every case without
 * firing on the app's own re-renders elsewhere in the tree.
 */
function watchForGoogleFrames() {
  stripGoogleArtifacts();
  const observer = new MutationObserver(stripGoogleArtifacts);
  observer.observe(document.body, { childList: true });
}

/**
 * Also watch inside the gadget container itself: the body-level observer
 * above is deliberately shallow, so it would miss an artifact Google nests
 * inside a wrapper div *within* its own gadget rather than appending as a
 * direct child of <body>. Scoping `subtree: true` to this small, mostly
 * static container catches that case without the cost of subtree-observing
 * the whole app tree (which would fire on every React re-render).
 */
function watchGadgetContainer(container: HTMLElement) {
  const observer = new MutationObserver(stripGoogleArtifacts);
  observer.observe(container, { childList: true, subtree: true });
}

/** Inject the widget script, hidden container, and chrome-hiding CSS once. */
function bootstrapGoogleTranslate() {
  if (typeof window === "undefined") return;
  if (document.getElementById(CONTAINER_ID)) return;

  const container = document.createElement("div");
  container.id = CONTAINER_ID;
  container.style.display = "none";
  container.setAttribute("aria-hidden", "true");
  document.body.appendChild(container);

  const style = document.createElement("style");
  style.textContent = `
    iframe.skiptranslate, .goog-te-banner-frame { display: none !important; visibility: hidden !important; }
    #${CONTAINER_ID}, .goog-te-gadget { display: none !important; }
    #goog-gt-tt, .goog-te-balloon-frame, .goog-tooltip, .goog-tooltip:hover { display: none !important; }
    .goog-text-highlight { background: none !important; box-shadow: none !important; }
    body { top: 0 !important; }
  `;
  document.head.appendChild(style);
  watchForGoogleFrames();
  watchGadgetContainer(container);

  window.googleTranslateElementInit = () => {
    if (window.__gtInited) return;
    const Ctor = getTranslateGoogle()?.translate?.TranslateElement;
    if (!Ctor) return;
    new Ctor({ pageLanguage: "en", autoDisplay: false }, CONTAINER_ID);
    window.__gtInited = true;
    labelGoogTeCombo();
  };

  if (!document.getElementById(SCRIPT_ID)) {
    const script = document.createElement("script");
    script.id = SCRIPT_ID;
    script.src =
      "https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit";
    document.body.appendChild(script);
  } else if (getTranslateGoogle()?.translate) {
    window.googleTranslateElementInit();
  }
}

/**
 * Resolve once the page has stopped being rewritten by the translation widget.
 * Google exposes no "done" signal, so watch the body instead: wait for the
 * first rewrite (up to START_MS), then for a quiet spell (QUIET_MS), with a
 * hard cap so the indicator can never hang. The control's own nodes (and the
 * menu it portals out and back) are `notranslate` and ignored. Returns a
 * cancel function.
 */
const TRANSLATE_START_MS = 6000;
const TRANSLATE_QUIET_MS = 600;
const TRANSLATE_MAX_MS = 10000;
function watchTranslationSettle(onSettled: () => void): () => void {
  const isOwn = (r: MutationRecord) => {
    const t = r.target instanceof Element ? r.target : r.target.parentElement;
    if (t?.closest(".notranslate")) return true;
    const nodes = [...r.addedNodes, ...r.removedNodes];
    return (
      nodes.length > 0 &&
      nodes.every((n) => n instanceof Element && n.classList.contains("notranslate"))
    );
  };
  let timer: ReturnType<typeof setTimeout>;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    observer.disconnect();
    clearTimeout(timer);
    clearTimeout(cap);
    onSettled();
  };
  const observer = new MutationObserver((records) => {
    if (records.every(isOwn)) return;
    clearTimeout(timer);
    timer = setTimeout(finish, TRANSLATE_QUIET_MS);
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  timer = setTimeout(finish, TRANSLATE_START_MS);
  const cap = setTimeout(finish, TRANSLATE_MAX_MS);
  return () => {
    done = true;
    observer.disconnect();
    clearTimeout(timer);
    clearTimeout(cap);
  };
}

/**
 * Apply a language selection to the live page. Returns "reload" when it
 * reloaded the page (nothing more to wait for) or "in-place" when the widget
 * is rewriting the live DOM.
 */
function applyLanguage(code: string): "reload" | "in-place" {
  // Always start from a clean slate so no broader-scope cookie from a prior
  // language survives (that stale cookie is what pins the page to the old
  // language and blocks the return to English).
  clearGoogTransCookie();

  if (code === "en") {
    // Reload so Google restores the original DOM (removing <font> wrappers).
    window.location.reload();
    return "reload";
  }

  setGoogTransCookie(code);
  const combo = document.querySelector<HTMLSelectElement>(".goog-te-combo");
  if (combo) {
    combo.value = code;
    combo.dispatchEvent(new Event("change"));
    return "in-place";
  }
  // Widget not ready yet — the cookie is set, so a reload applies it.
  window.location.reload();
  return "reload";
}

type MenuPlacement = "up" | "down";

interface TranslatePageControlProps {
  className?: string;
  /** Inline style for the trigger button (color/border to match the surface). */
  triggerStyle?: React.CSSProperties;
  /** Which way the language list opens. Default "down". */
  menuPlacement?: MenuPlacement;
}

type MenuCoords = { left: number; width: number } & (
  | { top: number; bottom?: never }
  | { bottom: number; top?: never }
);

export default function TranslatePageControl({
  className,
  triggerStyle,
  menuPlacement = "down",
}: TranslatePageControlProps) {
  const [open, setOpen] = useState(false);
  const [lang, setLang] = useState("en");
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  // True from the pick until the page is reloaded or the widget has finished
  // rewriting it; the menu is already closed by then, so the trigger shows it.
  const [translating, setTranslating] = useState(false);
  const stopWatchRef = useRef<(() => void) | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    // Cookie is only readable client-side; syncing it post-mount (rather than
    // during render) keeps SSR output "English" and avoids a hydration mismatch.
    const current = readCurrentLang();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLang(current);
    // Only inject the Google script when a translation is already active.
    // English visitors never pay for translate.google.com until they open the menu.
    if (current !== "en") bootstrapGoogleTranslate();
  }, []);

  // Compute the portaled menu's fixed position from the trigger at open time.
  const openMenu = () => {
    bootstrapGoogleTranslate();
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    const GAP = 8;
    setCoords(
      menuPlacement === "up"
        ? { left: r.left, width: r.width, bottom: window.innerHeight - r.top + GAP }
        : { left: r.left, width: r.width, top: r.bottom + GAP },
    );
    setOpen(true);
  };

  // Close on outside interaction, Escape, resize, or scrolling some ancestor
  // out from under the fixed menu. Scroll listens in the capture phase so it
  // also catches non-bubbling scroll on ancestor containers — but that means
  // it also fires for scrolling the menu's own list (a capture listener on
  // window sees every scroll event on the way down to its target, including
  // the portaled `<ul>` itself, since it's still a descendant of window in
  // the capturing chain even though it's outside the trigger's DOM subtree).
  // Without the menuRef check below, scrolling the language list to reach
  // items past the fold closed the menu instead of scrolling it.
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onResize = () => setOpen(false);
    const onScroll = (e: Event) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const current = LANGUAGES.find((l) => l.code === lang) ?? LANGUAGES[0];

  useEffect(() => () => stopWatchRef.current?.(), []);

  const choose = (code: string) => {
    setOpen(false);
    if (code === lang) return;
    setLang(code);
    setTranslating(true);
    stopWatchRef.current?.();
    stopWatchRef.current = null;
    // A reload keeps the indicator up until the page unloads.
    if (applyLanguage(code) === "in-place") {
      stopWatchRef.current = watchTranslationSettle(() => {
        stopWatchRef.current = null;
        setTranslating(false);
      });
    }
  };

  return (
    // `notranslate` keeps Google from translating the selector's own labels.
    <div className={`relative notranslate ${className ?? ""}`} translate="no">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (open ? setOpen(false) : openMenu())}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Translate this page"
        aria-busy={translating}
        // Type lives on the BUTTON rather than on the label span below, so a
        // caller can restyle it through `triggerStyle` — an inline style,
        // which beats these classes — and have the label follow. With
        // `text-sm font-medium` hardcoded on the span instead, the span won
        // its own size back and any such override silently did nothing. The
        // defaults are unchanged: the same 14px/500 every caller had.
        className="w-full flex items-center gap-2 px-3 h-11 rounded-lg border transition-colors hover:bg-black/5 text-sm font-medium"
        style={triggerStyle}
      >
        <FlagIcon code={current.code} emoji={current.flag} />
        <span className="flex-1 text-left truncate">{current.name}</span>
        {translating ? (
          <Loader2 className="w-4 h-4 shrink-0 animate-spin opacity-70" strokeWidth={2} aria-hidden />
        ) : (
          <ChevronDown className="w-4 h-4 shrink-0 opacity-70" strokeWidth={2} />
        )}
      </button>

      {open && coords &&
        createPortal(
          <ul
            ref={menuRef}
            role="listbox"
            aria-label="Choose a language"
            translate="no"
            className="notranslate fixed z-[60] max-h-72 overflow-y-auto rounded-lg border py-1 shadow-xl"
            style={{
              left: coords.left,
              width: coords.width,
              ...(coords.top != null ? { top: coords.top } : { bottom: coords.bottom }),
              background: "var(--card)",
              borderColor: "var(--border-light)",
            }}
          >
            {LANGUAGES.map((l) => (
              <li key={l.code}>
                <button
                  type="button"
                  role="option"
                  aria-selected={l.code === lang}
                  onClick={() => choose(l.code)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-black/5"
                  style={{ color: "var(--text)" }}
                >
                  <FlagIcon code={l.code} emoji={l.flag} />
                  <span className="text-sm flex-1">{l.name}</span>
                  {l.code === lang && (
                    <Check className="w-4 h-4 shrink-0" style={{ color: "var(--primary-600)" }} strokeWidth={2.5} />
                  )}
                </button>
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </div>
  );
}
