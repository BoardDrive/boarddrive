"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRole } from "@/lib/role-context";
import { useSaveGuard } from "@/lib/use-save-guard";
import { createApi } from "@/lib/api-client";
import { FadeIn } from "@/components/fade-in";
import { invalidateSettingsSnapshot } from "@/lib/settings-snapshot";
import {
  MINUTES_HEADER_IMAGE_MAX_CHARS,
  MINUTES_HEADER_IMAGE_MAX_HEIGHT_PX,
  MINUTES_HEADER_IMAGE_MAX_WIDTH_PX,
  MINUTES_HEADER_IMAGE_SETTING_KEY,
  MINUTES_HEADER_LAYOUT_SETTING_KEY,
  MINUTES_HEADER_SIZE_SETTING_KEY,
  isMinutesHeaderLayout,
  resolveMinutesHeaderLayout,
  resolveMinutesHeaderSize,
  type MinutesHeaderLayout,
} from "@/lib/minutes/header-image";
import { MINUTES_POINT_SIZE, MINUTES_SIZES } from "@/lib/minutes/text-sizes";

/**
 * The Minutes Header tile on Minutes Tools: an image for the top of exported
 * minutes (PDF, Word, Google Doc), where it sits, and how big the title and
 * district lines beside it print.
 *
 * It owns its three settings and saves only them, like AiMinutesCard, so the page
 * around it cannot overwrite them with a stale copy. Saves on change — an
 * upload or a layout click — like the page's other radio groups.
 *
 * The image is stored inline and capped (see header-image.ts). The server-side
 * settings snapshot leaves it out, so when the seed does not carry it this card
 * reads it from the full settings GET itself.
 */

const LAYOUT_OPTIONS: { value: MinutesHeaderLayout; label: string; description: string }[] = [
  {
    value: "left",
    label: "Beside the title",
    description: "A small image on the left with the title and district beside it. Best for a logo.",
  },
  {
    value: "center",
    label: "Centered banner",
    description: "The image centered above a centered title and district. Best for a wide banner.",
  },
  {
    value: "image-only",
    label: "Image only",
    description: "The image alone, full width, with no title or district text. For a banner that already names the district.",
  },
];

/** Scale an upload into the stored size, trying PNG first and JPEG if that is still too big. */
function shrinkToFit(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    const url = URL.createObjectURL(file);
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file could not be read as an image."));
    };
    img.onload = () => {
      URL.revokeObjectURL(url);
      let scale = Math.min(
        1,
        MINUTES_HEADER_IMAGE_MAX_WIDTH_PX / img.width,
        MINUTES_HEADER_IMAGE_MAX_HEIGHT_PX / img.height
      );
      for (let attempt = 0; attempt < 6; attempt++) {
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) break;
        const png = (ctx.drawImage(img, 0, 0, w, h), canvas.toDataURL("image/png"));
        if (png.length <= MINUTES_HEADER_IMAGE_MAX_CHARS) return resolve(png);
        // JPEG has no transparency, so lay it on white.
        ctx.globalCompositeOperation = "destination-over";
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        const jpeg = canvas.toDataURL("image/jpeg", 0.85);
        if (jpeg.length <= MINUTES_HEADER_IMAGE_MAX_CHARS) return resolve(jpeg);
        scale *= 0.75;
      }
      reject(new Error("That image is too detailed to store. Try a simpler or smaller one."));
    };
    img.src = url;
  });
}

function Bar({ w, h = 6, strong }: { w: string; h?: number; strong?: boolean }) {
  return (
    <div
      style={{
        width: w,
        height: h,
        borderRadius: 2,
        background: strong ? "var(--text-muted)" : "var(--border)",
      }}
    />
  );
}

/** A miniature of the letterhead, drawn with the district's real image. */
function HeaderSketch({ layout, src }: { layout: MinutesHeaderLayout; src: string | null }) {
  const image = src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      style={{
        display: "block",
        objectFit: "contain",
        maxWidth: layout === "left" ? 56 : layout === "center" ? 150 : "100%",
        maxHeight: layout === "left" ? 24 : layout === "center" ? 44 : 52,
      }}
    />
  ) : (
    <div
      style={{
        width: layout === "left" ? 28 : layout === "center" ? 110 : "100%",
        height: layout === "left" ? 24 : 36,
        background: "var(--border-light)",
        border: "1px dashed var(--border)",
        borderRadius: 3,
      }}
    />
  );
  return (
    <div
      aria-hidden="true"
      className="rounded-md px-3 py-3"
      style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
    >
      {layout === "left" ? (
        <div className="flex items-center gap-2">
          {image}
          <div className="flex flex-col gap-1.5 flex-1">
            <Bar w="70%" h={8} strong />
            <Bar w="45%" h={6} strong />
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-1.5">
          {image}
          {layout === "center" ? (
            <>
              <Bar w="55%" h={8} strong />
              <Bar w="35%" h={6} strong />
            </>
          ) : null}
        </div>
      )}
      <div style={{ borderBottom: "1px solid var(--text-muted)", margin: "8px 0 6px" }} />
      <div className="flex flex-col gap-1">
        <Bar w="38%" strong />
        <Bar w="28%" />
      </div>
    </div>
  );
}

export default function MinutesHeaderCard({
  initialSettings,
  delay,
}: {
  /** A snapshot that may or may not carry the image — see the file comment. */
  initialSettings: Record<string, string> | null;
  delay?: number;
}) {
  const { tenantSlug, brandLogo } = useRole();
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);

  const seedHasImage = initialSettings !== null && MINUTES_HEADER_IMAGE_SETTING_KEY in initialSettings;
  const [image, setImage] = useState<string | null>(
    seedHasImage ? initialSettings![MINUTES_HEADER_IMAGE_SETTING_KEY] || "" : null
  );
  const [layout, setLayout] = useState<string>(initialSettings?.[MINUTES_HEADER_LAYOUT_SETTING_KEY] ?? "");
  const [size, setSize] = useState<string>(initialSettings?.[MINUTES_HEADER_SIZE_SETTING_KEY] ?? "");
  const [status, setStatus] = useState<"" | "saving" | "saved" | "error">("");
  // Tells the settings modal whether a save is running or failed, so closing it
  // does not discard an edit that never saved.
  const guard = useSaveGuard();
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // A save in flight, so a late GET cannot paint over what was just chosen.
  const touchedRef = useRef(false);

  useEffect(() => {
    if (image !== null || !tenantSlug) return;
    let cancelled = false;
    api.settings
      .get()
      .then((data) => {
        if (cancelled || touchedRef.current) return;
        setImage(data[MINUTES_HEADER_IMAGE_SETTING_KEY] ?? "");
        setLayout(data[MINUTES_HEADER_LAYOUT_SETTING_KEY] ?? "");
        setSize(data[MINUTES_HEADER_SIZE_SETTING_KEY] ?? "");
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("[settings/minutes-tools] header image load failed:", err);
        setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [api, tenantSlug, image]);

  const save = async (patch: Record<string, string>) => {
    touchedRef.current = true;
    setStatus("saving");
    setError(null);
    guard.saving();
    try {
      invalidateSettingsSnapshot();
      await api.settings.update(patch);
      invalidateSettingsSnapshot();
      setStatus("saved");
      guard.saved();
      setTimeout(() => setStatus((s) => (s === "saved" ? "" : s)), 2000);
    } catch (err) {
      setStatus("error");
      const message = err instanceof Error ? err.message : "Save failed";
      setError(message);
      guard.failed(message);
    }
  };

  const onUpload = async (file: File) => {
    setError(null);
    let dataUrl: string;
    try {
      dataUrl = await shrinkToFit(file);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That image could not be used.");
      return;
    }
    setImage(dataUrl);
    await save({ [MINUTES_HEADER_IMAGE_SETTING_KEY]: dataUrl });
  };

  const onRemove = async () => {
    setImage("");
    await save({ [MINUTES_HEADER_IMAGE_SETTING_KEY]: "" });
  };

  const hasImage = !!image;
  const effective = resolveMinutesHeaderLayout(layout, hasImage);
  // What the sketches show: the header image, else the district logo the minutes fall back to.
  const previewSrc = image || brandLogo || null;

  return (
    <FadeIn
      delay={delay}
      data-tour="settings-minutes-header"
      className="rounded-xl p-6 mb-6"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
    >
      <div className="flex items-center justify-between mb-5">
        <h2
          className="font-semibold tracking-widest uppercase"
          style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
        >
          Minutes Header
        </h2>
        <span
          style={{
            fontSize: "0.875rem",
            color: status === "saved" ? "var(--success)" : status === "error" ? "var(--danger)" : "var(--text-light)",
            visibility: status ? "visible" : "hidden",
          }}
        >
          {status === "saving" ? "Saving..." : status === "saved" ? "Saved" : "Save failed"}
        </span>
      </div>

      <div className="space-y-4">
        <div data-setting={MINUTES_HEADER_IMAGE_SETTING_KEY}>
          <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Header Image
          </div>
          <p className="mb-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
            Printed at the top of exported minutes (PDF, Word and Google Docs). It is separate from the
            sidebar logo, so it can be a wide banner. Without one, minutes use the district logo.
            PNG or JPEG; large images are scaled down to fit.
          </p>
          {image === null && !loadFailed ? (
            <p style={{ fontSize: "0.875rem", color: "var(--text-light)" }}>Loading…</p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              {hasImage ? (
                <div
                  className="rounded-lg p-2 flex items-center justify-center"
                  style={{ background: "#fff", border: "1px solid var(--border)", maxWidth: 360 }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={image!} alt="Minutes header preview" style={{ maxWidth: "100%", maxHeight: 80, objectFit: "contain" }} />
                </div>
              ) : null}
              <label
                htmlFor="minutes-header-upload"
                className="cursor-pointer inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors"
                style={{ background: "var(--surface)", border: "1px solid var(--border)", color: "var(--text-muted)", fontSize: "0.875rem" }}
              >
                {hasImage ? "Replace image" : "Upload image"}
              </label>
              <input
                id="minutes-header-upload"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void onUpload(file);
                }}
              />
              {hasImage ? (
                <button
                  type="button"
                  onClick={() => void onRemove()}
                  className="text-sm transition-opacity hover:opacity-70"
                  style={{ color: "var(--danger)", fontSize: "0.875rem" }}
                >
                  Remove
                </button>
              ) : null}
            </div>
          )}
          {loadFailed ? (
            <p className="mt-2" style={{ fontSize: "0.8125rem", color: "var(--danger)" }}>
              Couldn&apos;t load the current header image. Reload to try again.
            </p>
          ) : null}
        </div>

        <div className="pt-4" data-setting={MINUTES_HEADER_LAYOUT_SETTING_KEY} style={{ borderTop: "1px solid var(--border-light)" }}>
          <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Header Layout
          </div>
          <div role="radiogroup" aria-label="Header Layout" className="grid gap-4 sm:grid-cols-3">
            {LAYOUT_OPTIONS.map((opt) => {
              const selected = effective === opt.value;
              return (
                <label
                  key={opt.value}
                  className="block cursor-pointer rounded-lg p-4 transition-colors"
                  style={{
                    border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                    background: selected ? "var(--primary-50)" : "var(--card)",
                  }}
                >
                  <div className="flex items-center gap-2 mb-3 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                    <input
                      type="radio"
                      name={MINUTES_HEADER_LAYOUT_SETTING_KEY}
                      value={opt.value}
                      checked={selected}
                      onChange={async () => {
                        if (!isMinutesHeaderLayout(opt.value)) return;
                        setLayout(opt.value);
                        await save({ [MINUTES_HEADER_LAYOUT_SETTING_KEY]: opt.value });
                      }}
                    />
                    {opt.label}
                  </div>
                  <HeaderSketch layout={opt.value} src={previewSrc} />
                  <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                    {opt.description}
                  </p>
                </label>
              );
            })}
          </div>
        </div>

        <div className="pt-4" data-setting={MINUTES_HEADER_SIZE_SETTING_KEY} style={{ borderTop: "1px solid var(--border-light)" }}>
          <div className="font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Header Text Size
          </div>
          <p className="mb-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
            The title and district lines. The rest of the minutes is {MINUTES_POINT_SIZE} pt.
            {effective === "image-only" ? " Image only prints neither line, so this applies once you pick another layout." : null}
          </p>
          <div role="radiogroup" aria-label="Header Text Size" className="grid gap-3 grid-cols-2 sm:grid-cols-4">
            {MINUTES_SIZES.map((pt) => {
              const selected = resolveMinutesHeaderSize(size) === pt;
              return (
                <label
                  key={pt}
                  className="flex cursor-pointer flex-col gap-2 rounded-lg p-3 transition-colors"
                  style={{
                    border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                    background: selected ? "var(--primary-50)" : "var(--card)",
                  }}
                >
                  <span className="flex items-center gap-2 font-medium tabular-nums" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                    <input
                      type="radio"
                      name={MINUTES_HEADER_SIZE_SETTING_KEY}
                      value={pt}
                      checked={selected}
                      onChange={async () => {
                        setSize(String(pt));
                        await save({ [MINUTES_HEADER_SIZE_SETTING_KEY]: String(pt) });
                      }}
                    />
                    {pt} pt
                  </span>
                  {/* The title at that size, scaled the way the sheet scales it. */}
                  <span
                    aria-hidden="true"
                    className="truncate font-bold"
                    style={{ color: "var(--primary-900)", fontSize: `calc(0.8125rem * ${pt} / ${MINUTES_POINT_SIZE})`, lineHeight: 1.2 }}
                  >
                    Minutes
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      </div>

      {error ? (
        <p className="mt-4" role="alert" style={{ fontSize: "0.875rem", color: "var(--danger)" }}>
          {error}
        </p>
      ) : null}
    </FadeIn>
  );
}
