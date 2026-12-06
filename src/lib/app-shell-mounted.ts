/**
 * Has the app shell finished its first commit in this document?
 *
 * False during the render that belongs to a cold page load, true for every
 * client navigation after it. Set from an effect in NavigationProgress (mounted
 * by AppShell on every page), and effects run after the render that reads this
 * — so a page mounting in that same first commit still sees false. Used by
 * DelayedLoader to tell "the boot loader is already showing" from "the user
 * just clicked a link".
 */
let mounted = false;

export function markAppShellMounted(): void {
  mounted = true;
}

export function appShellMounted(): boolean {
  return mounted;
}
