/**
 * The `fetch` every googleapis client in this app must be built with.
 *
 * gaxios (googleapis' HTTP layer) picks its client per environment, and on the
 * server it does not use the platform `fetch` — `Gaxios.#getFetch()` resolves
 * `typeof window === "undefined"` to `(await import("node-fetch")).default`.
 * Inside a Next server render that is fatal:
 *
 *     TypeError: ArrayBuffer is not detachable and could not be cloned.
 *         at ArrayBuffer.transfer
 *     Error: failed to pipe response
 *
 * node-fetch@3 returns a body whose ArrayBuffer Next cannot transfer when it
 * streams the RSC response. Two things make this especially expensive to
 * diagnose, and are why this file exists rather than a one-line option at each
 * call site:
 *
 *  1. **The Drive call succeeds.** The failure lands after the component has
 *     returned, while the response is being piped, so no try/catch around the
 *     Drive call can see it and the page 500s with no route in the stack.
 *  2. **It is not about Drive at all.** A bare `node-fetch` request in a page,
 *     with no googleapis involved, reproduces it exactly. Anything that reaches
 *     node-fetch during a render is affected.
 *
 * Passing the platform fetch keeps gaxios off that path entirely.
 */

/**
 * undici (the platform fetch) requires an explicit half-duplex declaration to
 * send a streamed body; node-fetch accepted a Node stream without one. Our own
 * uploads send Buffers (`multipartCreate`, `updateFileContent` in drive.ts),
 * because a lengthless stream body over Node 26's HTTP/2 `fetch` is what
 * Drive's upload service refused. This stays for any googleapis call that
 * still hands fetch a stream.
 */
type StreamableInit = RequestInit & { duplex?: "half" };

export const platformFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const opts: StreamableInit = { ...init };
  if (opts.body != null && typeof opts.body !== "string") opts.duplex = "half";
  // gaxios passes its own config object as `init` and a URL as `input`; both
  // are wider than fetch's contract, hence the normalisation.
  return fetch(String(input), opts);
}) as typeof fetch;
