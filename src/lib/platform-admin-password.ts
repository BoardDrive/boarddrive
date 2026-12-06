/**
 * The platform admin's password, from env only (there is no DB row).
 *
 * PLATFORM_ADMIN_PASSWORD_HASH (bcrypt) is the hosted product's form. A
 * district installing its own copy from the Deploy button cannot easily make a
 * bcrypt hash, so PLATFORM_ADMIN_PASSWORD (the password itself, stored as an
 * encrypted environment variable on the host) is accepted when no hash is set.
 * The hash wins when both are present. The plain value is compared through
 * SHA-256 digests with timingSafeEqual, so neither its length nor a prefix
 * leaks through timing.
 */
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

export function platformAdminPasswordConfigured(): boolean {
  return Boolean(process.env.PLATFORM_ADMIN_PASSWORD_HASH || process.env.PLATFORM_ADMIN_PASSWORD);
}

export async function verifyPlatformAdminPassword(password: string): Promise<boolean> {
  const hash = process.env.PLATFORM_ADMIN_PASSWORD_HASH;
  if (hash) return bcrypt.compare(password, hash);
  const plain = process.env.PLATFORM_ADMIN_PASSWORD;
  if (!plain) return false;
  const a = crypto.createHash("sha256").update(password).digest();
  const b = crypto.createHash("sha256").update(plain).digest();
  return crypto.timingSafeEqual(a, b);
}
