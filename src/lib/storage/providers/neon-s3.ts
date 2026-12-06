import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { ByteRange } from "@/lib/http/byte-range";
import type { HostedStorageConfig } from "../tenant-storage-config";
import { s3ObjectAlreadyGone } from "./s3-errors";

/**
 * One district's bucket in Neon Object Storage, over the S3 API.
 *
 * The surface deliberately mirrors ./vercel-blob.ts (put / head / getStream /
 * getBuffer / copy / delete / listPrefix / deletePrefix) so src/lib/storage/
 * files.ts reads the same whichever backend is behind it. Unlike Blob there is
 * no process-wide store: every district has its own bucket and credential, so a
 * store is built per tenant by ../tenant-store.ts and never shared across them.
 *
 * Neon requires path-style addressing (`forcePathStyle`) and rejects the
 * default request checksums the SDK adds, hence `WHEN_REQUIRED`.
 */
export function createS3Store(config: HostedStorageConfig) {
  const client = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  const Bucket = config.bucket;

  return {
    async put(
      key: string,
      body: Buffer | Uint8Array,
      contentType: string
    ): Promise<{ key: string; size: number }> {
      await client.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }));
      return { key, size: body.byteLength };
    },

    async head(key: string): Promise<{ size: number; contentType: string | null }> {
      const res = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
      return { size: res.ContentLength ?? 0, contentType: res.ContentType ?? null };
    },

    async getStream(
      key: string,
      range?: ByteRange
    ): Promise<{ stream: ReadableStream; size: number | null; contentType: string | null }> {
      const res = await client.send(
        new GetObjectCommand({
          Bucket,
          Key: key,
          Range: range ? `bytes=${range.start}-${range.end}` : undefined,
        })
      );
      if (!res.Body) throw new Error("Hosted file not found");
      if (range) {
        // serveByteRange has already emitted Content-Length for the slice and
        // streams this body verbatim, so a store that ignored the Range header
        // must fail loudly — otherwise pdf.js gets the file's first N bytes
        // labelled as bytes start–end. S3 answers a honored range with a real
        // 206 and Content-Range, which is what we check (Blob's SDK could not
        // report the status, so vercel-blob.ts has to infer it).
        const expected = range.end - range.start + 1;
        const honored =
          res.ContentRange?.startsWith(`bytes ${range.start}-`) === true ||
          (res.$metadata.httpStatusCode === 200 && res.ContentLength === expected);
        if (!honored) {
          throw new Error(
            `Hosted storage did not honor the byte range (bytes=${range.start}-${range.end}); refusing to serve a mismatched body`
          );
        }
      }
      return {
        stream: res.Body.transformToWebStream(),
        size: res.ContentLength ?? null,
        contentType: res.ContentType ?? null,
      };
    },

    async getBuffer(key: string): Promise<Buffer> {
      const res = await client.send(new GetObjectCommand({ Bucket, Key: key }));
      if (!res.Body) throw new Error("Hosted file not found");
      return Buffer.from(await res.Body.transformToByteArray());
    },

    async copy(fromKey: string, toKey: string): Promise<{ key: string }> {
      await client.send(
        new CopyObjectCommand({
          Bucket,
          Key: toKey,
          // CopySource is "bucket/key" with the key URL-encoded per segment.
          CopySource: `${Bucket}/${fromKey.split("/").map(encodeURIComponent).join("/")}`,
        })
      );
      return { key: toKey };
    },

    /** Idempotent: deleting an object that is already gone succeeds. */
    async delete(key: string): Promise<void> {
      try {
        await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
      } catch (err) {
        if (s3ObjectAlreadyGone(err)) return;
        throw err;
      }
    },

    async listPrefix(prefix: string): Promise<{ key: string; uploadedAt: Date }[]> {
      const out: { key: string; uploadedAt: Date }[] = [];
      let ContinuationToken: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken, MaxKeys: 1000 })
        );
        for (const obj of page.Contents ?? []) {
          if (obj.Key) out.push({ key: obj.Key, uploadedAt: obj.LastModified ?? new Date(0) });
        }
        ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (ContinuationToken);
      return out;
    },

    /**
     * Delete everything under a prefix. One DeleteObject per key rather than
     * the batch DeleteObjects call: the volumes here are small, and single
     * deletes are the part of the S3 API every compatible store implements.
     */
    async deletePrefix(prefix: string): Promise<number> {
      const listed = await this.listPrefix(prefix);
      for (let i = 0; i < listed.length; i += 10) {
        await Promise.all(listed.slice(i, i + 10).map((o) => this.delete(o.key)));
      }
      return listed.length;
    },

    /**
     * A short-lived URL the browser PUTs the file to directly, so upload bytes
     * never pass through a serverless function (4.5 MB body cap).
     *
     * `contentType` and `contentLength` are both signed, so the browser must
     * send exactly that type and exactly that many bytes. Signing the length is
     * what enforces the upload cap: Blob's delegation carried a size limit, and
     * a bare presigned PUT would otherwise accept an object of any size.
     */
    async presignPut(
      key: string,
      opts: { contentType: string; contentLength: number; expiresInSeconds: number }
    ): Promise<string> {
      return getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket,
          Key: key,
          ContentType: opts.contentType,
          ContentLength: opts.contentLength,
        }),
        { expiresIn: opts.expiresInSeconds, signableHeaders: new Set(["content-type", "content-length"]) }
      );
    },
  };
}

export type S3Store = ReturnType<typeof createS3Store>;

export { s3ObjectAlreadyGone };
