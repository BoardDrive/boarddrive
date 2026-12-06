/**
 * What a save function says about itself, for the buttons that show it.
 *
 * A save reports failure in one of two ways: it throws, or it resolves to
 * exactly `false`. Anything else (including `undefined`, which is what every
 * save written before this existed returns) counts as success.
 *
 * The second form exists because most save functions here are also called from
 * toggles, blur handlers and debounce timers that never `catch`. Making those
 * reject would turn a failed save into an unhandled rejection on every one of
 * them; resolving `false` lets the Save button tell the truth and leaves the
 * other callers exactly as they were.
 */
export type SaveOutcome = void | boolean;

/** Run a save and answer one question: did it work? Never rejects. */
export async function settleSave(
  run: () => SaveOutcome | Promise<SaveOutcome>,
): Promise<boolean> {
  try {
    return (await run()) !== false;
  } catch {
    return false;
  }
}
