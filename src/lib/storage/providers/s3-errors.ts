/**
 * Pure checks on errors the S3 client throws, with no AWS SDK import, so code
 * that only needs to classify an error (or only asks whether storage is
 * configured) does not load @aws-sdk/client-s3. Re-exported by ./neon-s3.
 */
/** True when an S3 error means the object does not exist (safe to clear DB columns). */
export function s3ObjectAlreadyGone(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === "NotFound" || e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404;
}
