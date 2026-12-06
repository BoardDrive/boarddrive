"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRole } from "@/lib/role-context";
import { signalRoutePageReady } from "@/lib/route-skeleton";
import { createApi } from "@/lib/api-client";
import DriveFolderPicker from "@/components/drive-folder-picker";
import { useSettingsModal } from "@/lib/settings-modal-context";
import FileStoragePanel from "@/components/file-storage-panel";
import GoogleDriveIcon from "@/components/google-drive-icon";
import { timeTo12h, timeTo24h } from "@/lib/meeting-time";
import { BILLING_AVAILABLE } from "@/ee/client";
import { TileSaveButton } from "../settings-shared";
import FileUploadsRow from "../file-uploads-row";
import AccessCard from "../access-card";
import { peekSettingsSnapshot, readSettingsSnapshot, invalidateSettingsSnapshot } from "@/lib/settings-snapshot";
import { useSaveGuard } from "@/lib/use-save-guard";
import { invalidatePublicConfig } from "@/lib/public-config";
import { FadeIn } from "@/components/fade-in";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import { TIME_ZONE_OPTIONS, TIME_ZONE_SETTING_KEY, resolveTimeZone } from "@/lib/time-zones";
import { newsreader, nunitoSans } from "@/app/fonts";
import { VIEWER_FONTS, VIEWER_FONT_SETTING_KEY, resolveViewerFont, type ViewerFontId } from "@/lib/viewer-font";
import { SIDEBAR_THEMES, isLightColor, resolveSidebarBg, sidebarThemeFor, sidebarTint } from "@/lib/nav-theme";

/**
 * One settings snapshot → every value this page renders, defaults included.
 *
 * Split out so the same mapping serves both entry points: the server-rendered
 * snapshot seeds initial state through it (no fetch, no "Loading settings…"),
 * and the fallback fetch applies it through the setters. `null` yields the
 * defaults the page used to hardcode in its useState calls, which is what a
 * district with no stored rows should see either way.
 */
function deriveMeetingSettings(
  data: Record<string, string> | null,
  /**
   * The logo as the shell already knows it (useRole) — a cacheable
   * /api/config/brand-logo URL rather than the stored image (see
   * src/lib/brand-logo.ts). It previews correctly as an <img src>, and the
   * settings PUT treats that URL as "unchanged", so saving the page never
   * writes it over the image. The snapshot fills in for a PLATFORM_ADMIN
   * session, whose district branding the shell strips.
   */
  shellBrandLogo: string | null,
  isMultiTenant: boolean,
) {
  const d = data ?? {};
  return {
    districtName: d.districtName || "",
    defaultLocation: d.defaultLocation || "",
    defaultMeetingTime: d.defaultMeetingTime || "",
    timeZone: resolveTimeZone(d[TIME_ZONE_SETTING_KEY]),
    driveRootFolderId: d.driveRootFolderId || "",
    videoRecordingLink: d.videoRecordingLink ?? "",
    // ?? not ||: a cleared logo is stored as "", which is the real answer and
    // must not fall through to the other source.
    brandLogo: d.brandLogo ?? shellBrandLogo ?? "",
    // What the sidebar actually shows for the stored value, so the picker
    // marks the swatch that is on screen. This used to default to navy, which
    // the page then saved alongside every other field.
    brandDark: resolveSidebarBg(d.brandDark, isMultiTenant),
    brandAccent: d.brandAccent || "#FFB92A",
    viewerFont: resolveViewerFont(d[VIEWER_FONT_SETTING_KEY]),
  };
}

export default function MeetingSettingsClient({
  initialSettings,
}: {
  /** Server-rendered snapshot, or null when this render could not produce one. */
  initialSettings: Record<string, string> | null;
}) {
  const pathname = usePathname();
  // Branding and district defaults live here. Public agenda visibility lives
  // on Meeting Tools; capability toggles (uploads, magic links) own themselves.
  const { role, isProEnabled, isMultiTenant, tenantSlug, brandLogo: shellBrandLogo } = useRole();
  // Connecting a Shared Drive of its own is Pro-only (driveConnectDenial in
  // plan-limits). Checked here so the offer replaces the setup steps, rather
  // than a district creating a Shared Drive, creating a folder and picking it
  // before the save refuses them three steps in.
  const driveConnectLocked = !isProEnabled;
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  // Memoized so effects can depend on it honestly: an unmemoized
  // createApi() returns a new object every render, which is why the load
  // effect below had to omit it and claim to run only on mount.
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);

  // A warm shared snapshot counts as a server seed: it is the same payload from
  // the same endpoint. Reading it HERE, during render, rather than in the effect
  // below is what removes the settings modal's "Loading settings…" flash — the
  // modal has no server render to pass `initialSettings`, so every panel it
  // opened took the fetch path.
  const seedSettings = initialSettings ?? peekSettingsSnapshot(tenantSlug);
  // Read once, at mount: useState only ever consults its initial value on the
  // first render, and after that the setters own these.
  const [seed] = useState(() => deriveMeetingSettings(seedSettings, shellBrandLogo, isMultiTenant));
  const [districtName, setDistrictName] = useState(seed.districtName);
  const [defaultLocation, setDefaultLocation] = useState(seed.defaultLocation);
  const [defaultMeetingTime, setDefaultMeetingTime] = useState(seed.defaultMeetingTime);
  const [timeZone, setTimeZone] = useState(seed.timeZone);
  const [driveRootFolderId, setDriveRootFolderId] = useState(seed.driveRootFolderId);
  const [videoRecordingLink, setVideoRecordingLink] = useState(seed.videoRecordingLink);

  // Opening this closes the settings dialog and hands off to the shell-level
  // mount — the connect flow cannot run inside a modal (see DriveConnectMount).
  const { openConnectDrive } = useSettingsModal();
  const [brandLogo, setBrandLogo] = useState<string>(seed.brandLogo);
  const [brandDark, setBrandDark] = useState<string>(seed.brandDark);
  const [brandAccent, setBrandAccent] = useState<string>(seed.brandAccent);
  const [viewerFont, setViewerFont] = useState<ViewerFontId>(seed.viewerFont);
  const sidebarBg = resolveSidebarBg(brandDark, isMultiTenant);
  const selectedTheme = sidebarThemeFor(sidebarBg);

  const [saveStatus, setSaveStatus] = useState<"" | "saving" | "saved" | "error">("");
  const [saveError, setSaveError] = useState<string | null>(null);
  // Tells the settings modal whether a save is running or failed, so closing it
  // does not discard an edit that never saved.
  const guard = useSaveGuard();
  const [loaded, setLoaded] = useState(seedSettings !== null);
  // The panel paints as one thing or not at all: the header used to arrive
  // ahead of the content and sit above a loading line, so a cold open read as
  // three separate paints. The gate also holds the mark once it appears, so a
  // load that lands a moment later cannot flash it. See settings-panel-loading.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(loaded);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Highest loadAttempt whose result we have applied. Seeded mounts start at 0
  // so the effect below is a no-op; cold mounts start at -1 until the first GET.
  // Comparing against this — not a live `peekSettingsSnapshot()` — is what
  // stops a save's invalidateSettingsSnapshot() from re-hydrating mid-toggle.
  const hydratedAttemptRef = useRef(seedSettings !== null ? 0 : -1);
  const brandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The brand triple as last loaded or saved — see the autosave effect below.
  const savedBrandRef = useRef(`${seed.brandLogo}|${seed.brandDark}|${seed.brandAccent}|${seed.viewerFont}`);

  useEffect(() => {
    signalRoutePageReady(pathname);
  }, [pathname]);

  const latestDataRef = useRef({ districtName, defaultLocation, defaultMeetingTime, timeZone, driveRootFolderId, brandLogo, brandDark, brandAccent, viewerFont, videoRecordingLink });
  useEffect(() => {
    latestDataRef.current = { districtName, defaultLocation, defaultMeetingTime, timeZone, driveRootFolderId, brandLogo, brandDark, brandAccent, viewerFont, videoRecordingLink };
  });

  const doSave = async () => {
    const d = latestDataRef.current;
    setSaveStatus("saving");
    setSaveError(null);
    guard.saving();
    try {
      // Any write makes the shared snapshot stale; a panel remounting later
      // in this session would otherwise paint pre-save values. Dropped BEFORE
      // the write so a request that throws after landing still invalidates,
      // and again AFTER it so a concurrent panel mount during the in-flight
      // PUT cannot leave the pre-save payload cached behind us.
      invalidateSettingsSnapshot();
      await api.settings.update({
        districtName: d.districtName,
        defaultLocation: d.defaultLocation,
        defaultMeetingTime: d.defaultMeetingTime,
        [TIME_ZONE_SETTING_KEY]: d.timeZone,
        driveRootFolderId: d.driveRootFolderId,
        brandLogo: d.brandLogo,
        brandDark: d.brandDark,
        brandAccent: d.brandAccent,
        [VIEWER_FONT_SETTING_KEY]: d.viewerFont,
        videoRecordingLink: d.videoRecordingLink,
      });
      invalidateSettingsSnapshot();
      // The Minute Maker reads the recording link via /api/config/public —
      // drop that shared cache so its recordings link picks up a new URL.
      invalidatePublicConfig();
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus((s) => s === "saved" ? "" : s), 2000);
      guard.saved();
      return true;
    } catch (err) {
      setSaveStatus("error");
      setTimeout(() => setSaveStatus((s) => s === "error" ? "" : s), 3000);
      // The corner indicator says "Save failed" and fades. That is fine for a
      // dropped connection, but the Drive folder checks reject with the one
      // sentence that tells an admin what to do about it — and this page saves
      // the folder the moment it is picked, so there is no Save button holding
      // the reason on screen. Keep it up until the next save.
      setSaveError(err instanceof Error ? err.message : "Save failed");
      guard.failed(err instanceof Error ? err.message : "Save failed");
      return false;
    }
  };

  // Fallback only. A server-rendered / warm snapshot has already seeded every
  // value above, so the common path does no fetch at all; this covers the
  // render that could not produce one and the "Try again" button (bumps
  // loadAttempt). Do not re-enter when a save invalidates the shared cache —
  // that raced the PUT and flickered every toggle back to its prior value.
  useEffect(() => {
    if (!tenantSlug) return;
    if (hydratedAttemptRef.current >= loadAttempt) return;
    let cancelled = false;
    setLoadError(null);
    readSettingsSnapshot(tenantSlug, () => api.settings.get()).then((data) => {
      if (cancelled) return;
      const next = deriveMeetingSettings(data, shellBrandLogo, isMultiTenant);
      setDistrictName(next.districtName);
      setDefaultLocation(next.defaultLocation);
      setDefaultMeetingTime(next.defaultMeetingTime);
      setTimeZone(next.timeZone);
      setDriveRootFolderId(next.driveRootFolderId);
      setVideoRecordingLink(next.videoRecordingLink);
      setBrandLogo(next.brandLogo);
      setBrandDark(next.brandDark);
      setBrandAccent(next.brandAccent);
      setViewerFont(next.viewerFont);
      // These are what's stored, not an edit — keep the brand autosave below
      // from reading the arrival of loaded values as a change to write back.
      savedBrandRef.current = `${next.brandLogo}|${next.brandDark}|${next.brandAccent}|${next.viewerFont}`;
      hydratedAttemptRef.current = loadAttempt;
      setLoaded(true);
    }).catch((err) => {
      if (cancelled) return;
      console.error("[settings/meeting] settings load failed:", err);
      setLoadError("Couldn't load settings. Check your connection and reload.");
      // Leave hydratedAttemptRef behind so Try again (loadAttempt++) re-fetches.
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [api, tenantSlug, loadAttempt, shellBrandLogo, isMultiTenant]);

  // Live-preview brand colors in the sidebar without a full page reload
  // Guard with `loaded` so the initial default state values don't flash over the server-set CSS vars
  useEffect(() => {
    if (!loaded) return;
    if (brandDark) {
      document.documentElement.style.setProperty("--brand-dark", brandDark);
      document.documentElement.style.setProperty("--nav-tint", sidebarTint(resolveSidebarBg(brandDark, isMultiTenant)));
    }
    if (brandAccent) document.documentElement.style.setProperty("--brand-accent", brandAccent);
  }, [brandDark, brandAccent, loaded, isMultiTenant]);

  // Auto-save brand fields (logo, colors) after state updates — but only once
  // they differ from what was loaded. `loaded` alone used to stand in for
  // "the admin changed something", which held while the values arrived from a
  // fetch (the effect's first run saw loaded === false and bailed). With the
  // snapshot seeded on the server they are correct at mount and `loaded` is
  // already true, so that guard would fire a full PUT — Drive folder
  // revalidation and all — on every page load. Compare instead.
  useEffect(() => {
    if (!loaded) return;
    const current = `${brandLogo}|${brandDark}|${brandAccent}|${viewerFont}`;
    if (current === savedBrandRef.current) return;
    savedBrandRef.current = current;
    if (brandTimerRef.current) clearTimeout(brandTimerRef.current);
    // Queued counts as saving. Without this, closing the panel inside the
    // debounce window unmounted it, the cleanup below cleared the timer, and the
    // edit was dropped without a save ever being attempted; with it, the modal
    // waits for the save.
    guard.saving();
    brandTimerRef.current = setTimeout(doSave, 600);
    return () => {
      if (brandTimerRef.current) clearTimeout(brandTimerRef.current);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandLogo, brandDark, brandAccent, viewerFont, loaded]);

  if (role !== "SUPERUSER" && role !== "PLATFORM_ADMIN") {
    return (
      <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
        <p style={{ color: "var(--text-muted)", fontSize: "1.125rem" }}>
          Access denied. Only administrators can view settings.
        </p>
        <Link href={`${prefix}/dashboard`} className="mt-2 inline-block" style={{ color: "var(--primary-500)", fontSize: "1rem" }}>
          &larr; Back to Meetings
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
      {!loadPending && (
        <FadeIn y={-8} className="mb-8">
          <div className="flex items-center justify-between">
            <h1
              className="font-semibold tracking-tight heading-accent"
              style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
            >
              Settings
            </h1>
            <span
              data-tour="settings-autosave"
              style={{
                fontSize: "0.875rem",
                color: saveStatus === "saved" ? "var(--success)" : saveStatus === "error" ? "var(--danger)" : saveStatus === "saving" ? "var(--text-light)" : "transparent",
                transition: "color 0.2s",
              }}
            >
              {saveStatus === "saving" ? "Saving..." : saveStatus === "saved" ? "Saved" : saveStatus === "error" ? "Save failed" : "Saved"}
            </span>
          </div>
          <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
            District info, agenda template, and notification settings.
          </p>
        </FadeIn>
      )}

      {loadPending ? (
        <SettingsPanelLoading visible={loaderVisible} />
      ) : loadError ? (
        <>
          <p style={{ color: "var(--text-muted)" }}>{loadError}</p>
          <button
            type="button"
            onClick={() => {
              setLoadError(null);
              setLoaded(false);
              setLoadAttempt((n) => n + 1);
            }}
            className="mt-2 text-sm font-medium"
            style={{ color: "var(--primary-500)" }}
          >
            Try again
          </button>
        </>
      ) : (
      <>

      {saveError && (
        <div
          className="rounded-xl p-4 mb-6 flex items-start justify-between gap-4"
          style={{ background: "#fef2f2", border: "1px solid var(--danger)", color: "var(--danger)" }}
        >
          <span style={{ fontSize: "0.9375rem" }}>{saveError}</span>
          <button
            type="button"
            onClick={() => setSaveError(null)}
            aria-label="Dismiss"
            style={{ color: "var(--danger)", fontSize: "1rem", lineHeight: 1 }}
          >
            ✕
          </button>
        </div>
      )}

      {/* District Info */}
      <FadeIn delay={0.08}
        className="rounded-xl p-6 mb-6"
        data-tour="settings-district-info"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
            Meeting Information
          </h2>
          <TileSaveButton onSave={doSave} />
        </div>
        <div className="space-y-5">
          <div>
            <label className="flex items-center gap-1.5 font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              District Name
            </label>
            <input
              type="text"
              value={districtName}
              onChange={(e) => setDistrictName(e.target.value)}
              onBlur={doSave}
              placeholder="e.g., Riverside Unified School District"
              className="w-full rounded-lg px-4 py-3 transition-colors"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
            />
          </div>
          <div>
            <label className="flex items-center gap-1.5 font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              Default Meeting Location
            </label>
            <input
              type="text"
              value={defaultLocation}
              onChange={(e) => setDefaultLocation(e.target.value)}
              onBlur={doSave}
              placeholder="e.g., District Board Room, 450 Main St"
              className="w-full rounded-lg px-4 py-3 transition-colors"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-[auto_1fr] sm:items-end">
            <div>
              <label className="flex items-center gap-1.5 font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                Default Meeting Time
              </label>
              <input
                type="time"
                value={timeTo24h(defaultMeetingTime)}
                onChange={(e) => setDefaultMeetingTime(timeTo12h(e.target.value))}
                onBlur={doSave}
                className="rounded-lg px-4 py-3 transition-colors"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
              />
            </div>
            <div>
              <label className="flex items-center gap-1.5 font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                Time Zone
              </label>
              <select
                value={timeZone}
                onChange={(e) => { setTimeZone(e.target.value); }}
                onBlur={doSave}
                className="w-full rounded-lg px-4 py-3 transition-colors"
                style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
              >
                {TIME_ZONE_OPTIONS.map((tz) => (
                  <option key={tz.value} value={tz.value}>{tz.label}</option>
                ))}
              </select>
            </div>
          </div>
          <div data-setting="videoRecordingLink">
            <label className="flex items-center gap-1.5 font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              Video Recording Link
            </label>
            <input
              type="url"
              value={videoRecordingLink}
              onChange={(e) => setVideoRecordingLink(e.target.value)}
              onBlur={doSave}
              placeholder="e.g., https://youtube.com/@yourdistrict"
              className="w-full rounded-lg px-4 py-3 transition-colors"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
            />
            <div className="mt-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
              Optional. Shown to the public at the top of Published Agendas. Leave blank if your district doesn&apos;t post recordings.
            </div>
          </div>
        </div>
      </FadeIn>

      {/* Branding. Available on every plan: putting a district's own logo on
          its agendas is not a model call, and Pro buys AI and nothing else. */}
      <FadeIn delay={0.12}
        data-tour="settings-branding"
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
            Branding
          </h2>
          <TileSaveButton onSave={doSave} />
        </div>

        {/* Logo */}
        <div className="mb-6">
          <label className="flex items-center gap-1.5 font-medium mb-2" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Logo
          </label>
          <div className="flex items-center gap-4">
            <div
              className="rounded-full shrink-0 overflow-hidden flex items-center justify-center"
              style={{ width: 56, height: 56, background: sidebarBg, border: "2px solid var(--border)" }}
            >
              {brandLogo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={brandLogo} alt="Logo preview" className="w-full h-full object-cover rounded-full" />
              ) : (
                <svg className="w-6 h-6" fill="none" stroke={isLightColor(sidebarBg) ? "rgba(0,0,0,0.3)" : "rgba(255,255,255,0.4)"} viewBox="0 0 24 24" strokeWidth="1.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3 21h18M3.75 3h16.5M4.5 3v18m15-18v18" />
                </svg>
              )}
            </div>
            <div>
              <label
                htmlFor="logo-upload"
                className="cursor-pointer inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors"
                style={{ background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text-muted)", fontSize: "0.875rem" }}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                </svg>
                Upload logo
              </label>
              <input
                id="logo-upload"
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const img = new window.Image();
                  const url = URL.createObjectURL(file);
                  img.onload = () => {
                    const canvas = document.createElement("canvas");
                    const maxSize = 256;
                    let w = img.width, h = img.height;
                    if (w > maxSize || h > maxSize) {
                      if (w > h) { h = Math.round(h * maxSize / w); w = maxSize; }
                      else { w = Math.round(w * maxSize / h); h = maxSize; }
                    }
                    canvas.width = w; canvas.height = h;
                    canvas.getContext("2d")?.drawImage(img, 0, 0, w, h);
                    setBrandLogo(canvas.toDataURL("image/png"));
                    URL.revokeObjectURL(url);
                  };
                  img.src = url;
                  e.target.value = "";
                }}
              />
              {brandLogo && (
                <button
                  onClick={() => setBrandLogo("")}
                  className="ml-2 text-sm transition-opacity hover:opacity-70"
                  style={{ color: "var(--danger)", fontSize: "0.875rem" }}
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Sidebar color — a fixed palette of light tints (SIDEBAR_THEMES), so
            every choice keeps the sidebar's dark-on-light text. Saves on click
            like the logo; the sidebar previews it live. */}
        <div>
          <label id="sidebar-color-label" className="flex items-center gap-1.5 font-medium mb-2" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Sidebar color
          </label>
          <div role="radiogroup" aria-labelledby="sidebar-color-label" className="flex flex-wrap gap-3">
            {SIDEBAR_THEMES.map((t) => {
              const selected = selectedTheme?.id === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setBrandDark(t.bg)}
                  className="flex flex-col items-center gap-1.5 rounded-lg p-1.5 transition-colors hover:bg-[var(--surface)]"
                >
                  <span
                    className="flex items-center justify-center rounded-full"
                    style={{
                      width: 40,
                      height: 40,
                      background: t.bg,
                      border: selected ? "2px solid var(--primary-700)" : "1px solid var(--border)",
                      boxShadow: selected ? "0 0 0 3px var(--card), 0 0 0 4px var(--primary-200)" : undefined,
                    }}
                  >
                    {selected && (
                      <svg className="w-4 h-4" fill="none" stroke="var(--primary-700)" viewBox="0 0 24 24" strokeWidth="3" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                      </svg>
                    )}
                  </span>
                  <span style={{ fontSize: "0.8125rem", color: selected ? "var(--text)" : "var(--text-muted)", fontWeight: selected ? 600 : 400 }}>
                    {t.label}
                  </span>
                </button>
              );
            })}
          </div>
          {!selectedTheme && (
            <p className="mt-2" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
              Your sidebar uses a custom color. Pick one above to replace it.
            </p>
          )}
        </div>

        {/* Agenda font — the typeface of the immersive agenda view only. Saves
            on click, like the logo and sidebar color above. */}
        <div className="mt-6">
          <label id="viewer-font-label" className="flex items-center gap-1.5 font-medium mb-2" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Agenda font
          </label>
          {/* Said inline, not in a tooltip: this file's cards no longer carry help
              tooltips. The text is the one main shipped with the picker. */}
          <p className="mb-3" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
            The typeface for reading the agenda in the full-screen agenda view. Georgia, Palatino and System use fonts built into each reader&apos;s device, so they look slightly different on Mac, Windows and phones. Notes also changes the layout: a narrower, quieter page with the recommended action highlighted and each file&apos;s description on its tile.
          </p>
          <div role="radiogroup" aria-labelledby="viewer-font-label" className={`${newsreader.variable} ${nunitoSans.variable} flex flex-col gap-4`}>
            {(["serif", "sans", "style"] as const).map((kind) => (
              <div key={kind}>
                <div className="mb-1.5 uppercase tracking-widest" style={{ fontSize: "0.6875rem", color: "var(--text-light)" }}>
                  {kind === "serif" ? "Serif" : kind === "sans" ? "Sans-serif" : "Font and layout"}
                </div>
                <div className="flex flex-wrap gap-3">
                  {VIEWER_FONTS.filter((f) => f.kind === kind).map((f) => {
                    const selected = viewerFont === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setViewerFont(f.id)}
                        className="rounded-lg px-4 py-2.5 text-left transition-colors hover:bg-[var(--surface)]"
                        style={{
                          border: selected ? "2px solid var(--primary-700)" : "1px solid var(--border)",
                          background: selected ? "var(--surface)" : "var(--card)",
                          minWidth: "9rem",
                        }}
                      >
                        <span className="block" style={{ fontFamily: f.stack, fontSize: `${1.25 * f.scale}rem`, color: "var(--text)", lineHeight: 1.2 }}>
                          {f.kind === "style" ? (
                            // A taste of the layout, not just the face: the
                            // highlighter the Notes view puts on a motion.
                            <>Aa <span style={{ background: "var(--notes-mark)", borderRadius: "3px", padding: "0 3px" }}>Regular Session</span></>
                          ) : (
                            "Aa Regular Session"
                          )}
                        </span>
                        <span className="block mt-1" style={{ fontSize: "0.8125rem", color: selected ? "var(--text)" : "var(--text-muted)", fontWeight: selected ? 600 : 400 }}>
                          {f.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>

      </FadeIn>

      {/* Files: the File uploads switch (every district), then Google Drive sync —
          optional, and only for multi-tenant districts. */}
      <FadeIn delay={0.32}
        data-tour="settings-google-drive"
        className="rounded-xl p-6 mb-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-semibold tracking-widest uppercase flex items-center gap-2" style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}>
            Files
          </h2>
        </div>
        <FileUploadsRow
          initialSettings={seedSettings}
          syncSection={
            isMultiTenant && role !== "PLATFORM_ADMIN" ? (
              <div className="mt-5 pt-5" style={{ borderTop: "1px solid var(--border-light)" }}>
                <h3 className="font-medium flex items-center gap-1.5 mb-2" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
                  Google Drive sync (optional)
                </h3>
                <p className="mb-3" style={{ color: "var(--text-muted)", fontSize: "0.9375rem", lineHeight: 1.5 }}>
                  Syncing Google to BoardDrive is an optional step that keeps a copy
                  of all your BoardDrive files in your district&apos;s Google Drive
                  account.
                </p>
                {/* Sub-Pro districts see this card, they just cannot use it.
                    Hiding it outright would be the wrong move — a district below Pro
                    is exactly who needs to know Pro connects their own Drive, and
                    the repo already holds that line for billing (a free tenant must be
                    able to reach the page that sells them a paid one). So the card
                    stays and the controls are replaced by the offer.

                    This is presentation only. The server refuses the same thing twice
                    over — driveConnectDenial() on the settings write AND on the share
                    route — so a district that never renders this unlocked still
                    cannot connect a Drive below Pro. */}
                {driveConnectLocked ? (
                  <div
                    className="rounded-xl p-4"
                    style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
                  >
                    <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem", lineHeight: 1.5 }}>
                      Connecting your district&apos;s own Google Shared Drive is part of the
                      paid plan. Your files are still stored privately for you in the
                      meantime — nothing is lost by waiting.
                    </p>
                    {BILLING_AVAILABLE && (
                      <Link
                        href={`${prefix}/admin/settings/billing`}
                        className="mt-3 inline-block font-medium underline"
                        style={{ color: "var(--primary-700)", fontSize: "0.9375rem" }}
                      >
                        See plans
                      </Link>
                    )}
                  </div>
                ) : (
                  <>
                    {/* Two entry points, and which one an admin gets is decided by
                        whether a folder is already connected.

                        NOT connected: one button, because the instructions are only
                        worth reading once and the work starts when the modal opens —
                        minting this district's service account while they are off in
                        Drive making the Shared Drive, rather than after the pick when
                        they are watching a spinner. The steps that used to sit here
                        inline moved into that modal with it; keeping a copy would give
                        a district two sets of instructions to drift apart.

                        Already connected: the folder field, which is the surface for
                        changing or re-testing one — a job that needs no instructions
                        and no second run at provisioning. */}
                    <div>
                      {driveRootFolderId ? (
                        <DriveFolderPicker
                          value={driveRootFolderId}
                          onChange={setDriveRootFolderId}
                          onSaved={(id) => {
                            setDriveRootFolderId(id);
                            latestDataRef.current = { ...latestDataRef.current, driveRootFolderId: id };
                          }}
                          tenantSlug={tenantSlug}
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={openConnectDrive}
                          className="w-full flex items-center justify-center gap-3 rounded-xl px-6 py-5 font-semibold transition-all hover:opacity-90"
                          style={{
                            border: "2px dashed var(--border)",
                            background: "var(--surface)",
                            color: "var(--primary-900)",
                            fontSize: "0.875rem",
                          }}
                        >
                          <GoogleDriveIcon className="w-6 h-6" />
                          Connect Google Drive
                        </button>
                      )}
                      {/* Where new files go, and the move action for the ones already
                          in hosted storage. Connecting points new uploads at Drive;
                          the files already written stay put until a superuser moves
                          them here. */}
                      <FileStoragePanel />
                    </div>
                    {/* The connect flow itself is NOT rendered here. It mounts at the
                        shell (DriveConnectMount) and this panel closes as it opens —
                        the Google Picker cannot take a click while any modal dialog
                        holds `pointer-events: none` on <body>, and settings is one.
                        Reopening lands back on this panel, remounted, so the folder
                        it saved arrives through the normal settings fetch. */}
                  </>
                )}
              </div>
            ) : role === "SUPERUSER" ? (
              // A district's own copy (single-district): no Drive sync card, but
              // still where files go — and the notice that sets up storage when
              // there is none. Without this, that notice had no way onto the screen.
              <FileStoragePanel />
            ) : null
          }
        />
      </FadeIn>

      <AccessCard initialSettings={seedSettings} />
      </>
      )}
    </div>
  );
}
