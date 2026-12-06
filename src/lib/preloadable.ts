/**
 * A lazily loaded module that can be warmed ahead of the render that needs it.
 *
 * `next/dynamic` and `React.lazy` start the download at first render and
 * always suspend that render, even when the module is already in memory. The
 * editor loaders need two things those don't give: to start the chunk
 * download in parallel with their data fetch (rather than shipping the editor
 * in the loader's own chunk, which makes the fetch wait for it), and to render
 * synchronously on the warm path, where hover prefetch already loaded both.
 * `get()` answers the second; `load()` the first, de-duplicated.
 */
export function preloadable<T>(importer: () => Promise<{ default: T }>) {
  let loaded: T | null = null;
  let pending: Promise<T> | null = null;
  return {
    get: (): T | null => loaded,
    load: (): Promise<T> => {
      pending ??= importer().then(
        (mod) => (loaded = mod.default),
        (err) => {
          // Let a "Try again" re-request a chunk that failed to download.
          pending = null;
          throw err;
        },
      );
      return pending;
    },
  };
}
