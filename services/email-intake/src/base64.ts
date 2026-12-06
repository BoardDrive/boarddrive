/** Base64 for large buffers. Chunked so `String.fromCharCode(...)` never gets an
 *  argument list long enough to overflow the stack, and so a few megabytes are
 *  not built one concatenation per byte. */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}
