/**
 * Whether the rail's Archive date stack has to fold to keep the nav on screen.
 *
 * The rail is already the narrow layout, so a short window has nowhere to give:
 * the nav column overflows, a scrollbar appears, and the icons below Archive go
 * off the bottom. Past meetings are the least urgent thing in that column, so
 * they fold and the nav fits again.
 *
 * The decision is asymmetric on purpose. Folding the stack is what removes the
 * overflow, so a symmetric test ("is it overflowing?") is true, then false one
 * frame later, then true again — the stack blinks at exactly the height where
 * it matters. Instead: fold on the first overflow, and unfold only once the
 * leftover room would still hold the stack at its measured height. Between
 * those two points the answer sticks.
 *
 * `datesHeight` is the stack's last measured height. It is only readable while
 * the stack is mounted, which is why the caller keeps it rather than passing a
 * live measurement — folded, there is nothing left to measure.
 *
 * The 1px slack on both comparisons absorbs sub-pixel layout: a scrollHeight
 * that lands a fraction above clientHeight is not an overflow anyone can see.
 */
export function railDatesStayFolded(
  folded: boolean,
  metrics: { clientHeight: number; scrollHeight: number; datesHeight: number }
): boolean {
  const { clientHeight, scrollHeight, datesHeight } = metrics;
  if (!folded) return scrollHeight > clientHeight + 1;
  return clientHeight - scrollHeight < datesHeight + 1;
}
