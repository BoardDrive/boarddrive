import ThinkingLogo from "@/components/thinking-logo";

/**
 * What the three editor pages (agenda edit, item edit, minutes edit) show while
 * their data loads: the bouncing logo, centred in the content area.
 *
 * It replaces the header-row skeleton these pages used to draw. The editors are
 * static client shells hydrated from a fetch, so nothing about the page is
 * known until it arrives; a centred mark says "working" without pretending to
 * know the layout, and it matches the boot loader a cold load shows just before
 * it (app-boot-loader.tsx).
 *
 * Wrap it in `<DelayedLoader coldBoot>` so a fast load never flashes it, and a
 * cold page load keeps the boot loader where it already is instead of this.
 */
export function EditorLoader({ label }: { /** Screen-reader name: "Loading {label}". */ label: string }) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <ThinkingLogo kind="bounce" size={96} label={`Loading ${label}`} />
    </div>
  );
}
