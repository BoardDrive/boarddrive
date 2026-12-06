/**
 * The settings dialog's frame, shared by the district Settings modal and the
 * minutes editor's Customize Minutes modal so the two stay one interface.
 * A plain module: importing it does not pull either modal's chunk.
 */

/** Dialog size: full screen on mobile, a fixed composer-sized box above md. */
export const SETTINGS_FOOTPRINT =
  "max-w-[100vw] md:max-w-[1080px] h-[100dvh] md:h-[min(90vh,950px)] rounded-none md:rounded-lg";

/** DialogContent classes beyond the footprint. */
export const SETTINGS_DIALOG_CLASS =
  "flex flex-col gap-0 overflow-hidden p-0 duration-0 data-[state=open]:animate-none data-[state=closed]:animate-none sm:max-w-[1080px]";

/** The dark left nav. */
export const SETTINGS_NAV_STYLE = { background: "#1e2530", borderColor: "rgba(255,255,255,0.08)" } as const;

/** One nav entry; `active` is the open panel. */
export function settingsNavButtonClass(active: boolean): string {
  return [
    "flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left transition-colors",
    active ? "bg-white/15 text-white" : "text-white/55 hover:bg-white/8 hover:text-white",
  ].join(" ");
}
