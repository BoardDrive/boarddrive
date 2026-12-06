/**
 * Standard Webhooks signing — the sending half of the scheme the app verifies
 * in `src/lib/agenda-intake/signature.ts`.
 *
 * HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`, keyed by the base64 bytes
 * after the `whsec_` prefix, sent as `v1,<base64>`. WebCrypto rather than
 * `node:crypto` because this runs on Workers. `sign.test.ts` feeds the output
 * to the app's own verifier, so the two halves cannot drift apart unnoticed.
 */

import { bytesToBase64 } from "./base64.ts";

const encoder = new TextEncoder();

/** Tolerates the URL-safe alphabet and missing padding, like Node's Buffer does. */
function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const standard = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(standard);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function signDelivery(
  secret: string,
  id: string,
  timestampSeconds: number,
  body: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    base64ToBytes(secret.trim().replace(/^whsec_/, "")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${id}.${timestampSeconds}.${body}`)
  );
  return `v1,${bytesToBase64(new Uint8Array(signature))}`;
}
