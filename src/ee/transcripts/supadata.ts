/**
 * Supadata.ai client for fetching YouTube video transcripts.
 *
 * We use Supadata instead of scraper libraries (youtube-transcript-api,
 * youtube-caption-extractor) because YouTube blocks datacenter IPs — those
 * libraries fail in production on Vercel. Supadata handles the proxy
 * infrastructure.
 *
 * Three calls, three prices:
 *   - `checkYoutubeCaptions()`   GET /v1/transcript?mode=native&text=true —
 *     the pre-flight. It answers "does this video have captions at all" for one
 *     credit, BEFORE a minutes job is queued, so a captionless video is flagged
 *     at the modal instead of surfacing 10 minutes later as a failure email.
 *     The transcript it returns is discarded; the pipeline fetches it properly
 *     when the job runs. The answer is ADVISORY — the dialog warns on it and
 *     still lets the requester run the video.
 *   - native transcript          GET /v1/transcript?mode=native — 1 credit, the
 *     video's own captions, with timestamps.
 *   - generated transcript       GET /v1/transcript?mode=auto — Supadata runs
 *     ASR when the video has no captions. Billed per minute of video, and long
 *     videos come back as a job id that has to be polled.
 *
 * THE PRE-FLIGHT ASKS FOR THE CAPTIONS THEMSELVES, AND THAT IS DELIBERATE.
 *
 * It used to read `transcriptLanguages` off the `/v1/youtube/video` metadata
 * endpoint and call the video captionless when that array was empty. Supadata
 * then removed the field, so it came back `undefined`, `Array.isArray()` said
 * no, and every video on earth — captions or not — was reported as having
 * none. The YouTube input was a dead end for everyone until this was fixed.
 *
 * The bug was not the removed field. It was that an ABSENT answer and a
 * NEGATIVE answer were computed into the same `false`. The shape below cannot
 * make that mistake again: "no captions" is only ever returned when Supadata
 * explicitly says `transcript-unavailable`, and every other failure throws, so
 * the route reports it as unknown and lets the requester through. When this
 * check is wrong it must be wrong in the direction of letting a job run.
 *
 * `/v1/youtube/video` and `/v1/youtube/transcript` are both deprecated in
 * favour of the universal `/v1/metadata` and `/v1/transcript`. Don't go back.
 *
 * NOTHING IN THE PRODUCT REACHES THE GENERATED PATH TODAY. It is kept — with
 * its tests — because it is the shape to restore if the arithmetic changes,
 * and it is deliberately unwired for two reasons:
 *
 *   Cost. At 2 credits per minute of video a two-hour board meeting is 240
 *   credits, against 100/month on Supadata's free tier and 3,000/month on the
 *   $17 plan. The same meeting transcribes on the Deepgram path this app
 *   already has for roughly half the price.
 *
 *   Privacy. Supadata's ASR is neither the AI Gateway (zeroDataRetention) nor
 *   Deepgram (mip_opt_out=true) — the two paths this repo asserts a retention
 *   guarantee on. Wiring it back up means answering that question first, and
 *   adding an equivalent opt-out flag if they may train on submitted media.
 *
 * So a video with no captions gets a warning at the dialog pointing at the
 * audio upload, which the requester can press past. That is a product
 * decision, not a limit of this client.
 *
 * Docs: https://supadata.ai/youtube-transcript-api
 */
import { getPlatformSetting } from "@/lib/settings";
import type { TranscriptResult } from "@/ee/ai/minutes-shared";

const BASE = "https://api.supadata.ai/v1";
/** Universal metadata. Replaces the deprecated `/v1/youtube/video`. */
const METADATA_ENDPOINT = `${BASE}/metadata`;
/**
 * Universal transcript, for every mode. Replaces the deprecated
 * `/v1/youtube/transcript`; `mode` is what separates the free-ish native read
 * from the metered ASR one, so it is always set explicitly below.
 */
const TRANSCRIPT_ENDPOINT = `${BASE}/transcript`;

/** Supadata's published rate for an ASR-generated transcript. */
const SUPADATA_GENERATE_CREDITS_PER_MINUTE = 2;

/** How often the generated-transcript job is polled. Status checks are free. */
const JOB_POLL_INTERVAL_MS = 5_000;

type SupadataErrorCode =
  /** No `supadataApiKey` platform setting. */
  | "not-configured"
  /** Video is private, deleted, or not a video. */
  | "not-found"
  /** Video exists but has no captions, and generation was not requested. */
  | "transcript-unavailable"
  /** Supadata rejected the key or the account is out of credits. */
  | "quota"
  /** Anything else Supadata answered with, plus transport failures. */
  | "upstream";

export class SupadataError extends Error {
  constructor(
    readonly code: SupadataErrorCode,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "SupadataError";
  }
}

interface SupadataSegment {
  text: string;
  offset: number; // start time in milliseconds
  duration: number; // duration in milliseconds
  lang?: string;
}

interface SupadataTranscriptResponse {
  // Segment array (default — no text=true)
  content?: SupadataSegment[] | string;
  // Flat text (text=true mode — we no longer request this)
  text?: string;
  lang?: string;
  available_langs?: string[];
  // Present instead of a transcript when the work is async.
  jobId?: string;
}

/**
 * `/v1/metadata`. Deliberately NOT used to answer the caption question — the
 * field that used to carry it (`transcriptLanguages`) was removed, and reading
 * a caption answer out of an absent field is the bug this file's header
 * describes. This is for the human-facing facts in the "no captions" message
 * and nothing else.
 */
interface SupadataMetadataResponse {
  id?: string;
  title?: string;
  duration?: number; // seconds
}

interface SupadataJobResponse {
  status?: "queued" | "active" | "completed" | "failed";
  result?: SupadataTranscriptResponse | null;
  error?: { error?: string; message?: string; details?: string } | null;
}

export interface YoutubeCaptionCheck {
  /**
   * The video publishes captions we can read for one credit.
   *
   * `false` means Supadata said `transcript-unavailable` — an actual answer.
   * A check that could not be completed does NOT land here as `false`; it
   * throws, and the route turns it into `check: null` so the requester is
   * still allowed to submit.
   */
  hasCaptions: boolean;
  /** Caption language codes, e.g. `["en"]`. Empty when Supadata named none. */
  languages: string[];
  /**
   * The fields below describe the video rather than its captions, and are
   * populated only on the `hasCaptions: false` path — that is the one the
   * dialog writes a message from. Fetching them costs a second call, so the
   * common path doesn't pay for facts nothing reads.
   */
  durationSeconds: number | null;
  title: string | null;
  /** What an ASR-generated transcript of this video would cost, if known. */
  generateCredits: number | null;
}

interface FetchTranscriptOptions {
  /**
   * Pay for ASR when the video has no captions of its own. Sent as
   * `mode=auto`, not `mode=generate`: the requester has consented to the
   * generated price, and auto only ever charges less (it still takes native
   * captions for one credit if the pre-flight metadata was stale).
   */
  generate?: boolean;
  /** Wall-clock ceiling for the generated-transcript poll loop. */
  timeBudgetMs?: number;
}

async function requireApiKey(): Promise<string> {
  const apiKey = await getPlatformSetting("supadataApiKey");
  if (!apiKey) {
    throw new SupadataError(
      "not-configured",
      "Supadata API key not configured (supadataApiKey setting)"
    );
  }
  return apiKey;
}

/**
 * Turn a non-2xx response — or a 206, which `response.ok` calls a success —
 * into a typed error. Supadata answers 206 with `error: "transcript-unavailable"`
 * when a video has no captions, which used to fall through to the JSON parse
 * below and surface as "Supadata returned an empty transcript".
 */
async function errorFor(response: Response, context: string): Promise<SupadataError> {
  const bodyText = await response.text().catch(() => "");
  let code: string | null = null;
  try {
    code = (JSON.parse(bodyText) as { error?: string }).error ?? null;
  } catch {
    code = null;
  }
  if (response.status === 206 || code === "transcript-unavailable") {
    return new SupadataError(
      "transcript-unavailable",
      "This video has no captions available.",
      response.status
    );
  }
  if (response.status === 404 || code === "not-found") {
    return new SupadataError(
      "not-found",
      "That video could not be read — it may be private, unlisted to this account, or removed.",
      response.status
    );
  }
  if (response.status === 401 || response.status === 402 || response.status === 429) {
    return new SupadataError(
      "quota",
      "The transcript service rejected the request — its API key may be invalid or out of credits.",
      response.status
    );
  }
  return new SupadataError(
    "upstream",
    `${context} failed: ${response.status} ${response.statusText} ${bodyText}`.trim(),
    response.status
  );
}

function isTranscriptUnavailable(response: Response, data: unknown): boolean {
  if (response.status === 206) return true;
  return (data as { error?: string } | null)?.error === "transcript-unavailable";
}

/** Shared shape handling for both transcript endpoints and the job result. */
function toTranscriptResult(
  data: SupadataTranscriptResponse,
  source: string,
  elapsedMs: number
): TranscriptResult {
  if (Array.isArray(data.content)) {
    const segments = data.content as SupadataSegment[];
    const fullText = segments.map((s) => s.text).join(" ");

    console.log(
      `[supadata] Fetched ${source} transcript in ${(elapsedMs / 1000).toFixed(1)}s ` +
        `(${fullText.length.toLocaleString()} chars, ${segments.length} segments, lang=${data.lang ?? "unknown"})`
    );

    if (!fullText.trim()) {
      throw new SupadataError("transcript-unavailable", "Supadata returned an empty transcript");
    }

    const lastSeg = segments[segments.length - 1];
    const durationSeconds = lastSeg
      ? (lastSeg.offset + lastSeg.duration) / 1000
      : undefined;

    return {
      text: fullText,
      durationSeconds,
      segments: segments.map((s) => ({
        start: s.offset / 1000,
        end: (s.offset + s.duration) / 1000,
        text: s.text,
      })),
    };
  }

  // Fallback: flat text response
  const transcript =
    typeof data.content === "string" ? data.content : (data.text ?? "");

  console.log(
    `[supadata] Fetched ${source} transcript in ${(elapsedMs / 1000).toFixed(1)}s ` +
      `(${transcript.length.toLocaleString()} chars, no segments, lang=${data.lang ?? "unknown"})`
  );

  if (!transcript.trim()) {
    throw new SupadataError("transcript-unavailable", "Supadata returned an empty transcript");
  }
  return { text: transcript };
}

/** Credits an ASR-generated transcript of a video this long would cost. */
function generateCreditsFor(durationSeconds: number | null | undefined): number | null {
  if (typeof durationSeconds !== "number" || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }
  return Math.ceil(durationSeconds / 60) * SUPADATA_GENERATE_CREDITS_PER_MINUTE;
}

/**
 * Video facts for the "no captions" message. Best-effort by design: failing to
 * learn a video's length must never turn a known caption answer into an error,
 * so everything here degrades to null.
 */
async function fetchVideoFacts(
  apiKey: string,
  youtubeUrl: string
): Promise<{ durationSeconds: number | null; title: string | null }> {
  const empty = { durationSeconds: null, title: null };
  try {
    const url = new URL(METADATA_ENDPOINT);
    url.searchParams.set("url", youtubeUrl);
    const response = await fetch(url.toString(), {
      method: "GET",
      headers: { "x-api-key": apiKey },
    });
    if (!response.ok) return empty;
    const data = (await response.json()) as SupadataMetadataResponse;
    return {
      durationSeconds:
        typeof data.duration === "number" && Number.isFinite(data.duration) ? data.duration : null,
      title: typeof data.title === "string" ? data.title : null,
    };
  } catch (err) {
    console.warn("[supadata] Video metadata lookup failed (non-fatal):", err);
    return empty;
  }
}

/**
 * The confirmed-captionless answer, enriched with the facts the dialog's
 * message reads. Reached only from an explicit `transcript-unavailable`.
 */
async function noCaptions(apiKey: string, youtubeUrl: string): Promise<YoutubeCaptionCheck> {
  const facts = await fetchVideoFacts(apiKey, youtubeUrl);
  console.log(`[supadata] Caption check: no captions published for ${youtubeUrl}`);
  return {
    hasCaptions: false,
    languages: [],
    ...facts,
    generateCredits: generateCreditsFor(facts.durationSeconds),
  };
}

/**
 * Pre-flight: does this video have captions?
 *
 * Asks for the captions themselves in native mode and throws away the text —
 * see the header for why the metadata endpoint cannot answer this any more.
 * One credit, made before a job row exists, so the answer arrives while the
 * requester is still looking at the dialog.
 *
 * Returns `hasCaptions: false` ONLY on an explicit `transcript-unavailable`.
 * Every other failure throws, because the caller's job is to distinguish "this
 * video has none" from "we could not find out", and only the first is grounds
 * for refusing the run.
 */
export async function checkYoutubeCaptions(youtubeUrl: string): Promise<YoutubeCaptionCheck> {
  const apiKey = await requireApiKey();

  const url = new URL(TRANSCRIPT_ENDPOINT);
  url.searchParams.set("url", youtubeUrl);
  url.searchParams.set("mode", "native");
  // Flat text, not segments: the payload is discarded either way, so ask for
  // the cheap shape. The pipeline re-fetches with timestamps when it runs.
  url.searchParams.set("text", "true");

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: "GET",
      headers: { "x-api-key": apiKey },
    });
  } catch (err) {
    throw new SupadataError(
      "upstream",
      `Could not reach the transcript service: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!response.ok || response.status === 206) {
    const error = await errorFor(response, "Supadata caption check");
    // The one negative answer we trust. Anything else — quota, 500, a shape we
    // don't recognise — propagates as an error the route reports as unknown.
    if (error.code === "transcript-unavailable") return noCaptions(apiKey, youtubeUrl);
    throw error;
  }

  const data = (await response.json().catch(() => null)) as SupadataTranscriptResponse | null;
  // Supadata also reports this in the body of an otherwise-2xx response.
  if (data && isTranscriptUnavailable(response, data)) return noCaptions(apiKey, youtubeUrl);

  // A long video answers with a job id instead of text. That still means
  // captions exist — the job was accepted — so answer yes and let it go
  // uncollected rather than making the dialog wait out a poll for a transcript
  // we are about to discard.
  const queued = typeof data?.jobId === "string" && data.jobId.length > 0;
  const lang = typeof data?.lang === "string" ? data.lang : null;

  console.log(
    `[supadata] Caption check for ${youtubeUrl}: captions present ` +
      `(${queued ? "queued as a job" : `lang=${lang ?? "unknown"}`})`
  );

  return {
    hasCaptions: true,
    languages: lang ? [lang] : [],
    durationSeconds: null,
    title: null,
    generateCredits: null,
  };
}

/** Poll a generated-transcript job to completion. Status checks cost nothing. */
async function pollTranscriptJob(
  apiKey: string,
  jobId: string,
  startMs: number,
  timeBudgetMs: number
): Promise<TranscriptResult> {
  const deadline = startMs + timeBudgetMs;
  let polls = 0;

  for (;;) {
    if (Date.now() >= deadline) {
      throw new SupadataError(
        "upstream",
        `Transcribing this video took longer than the ${Math.round(timeBudgetMs / 1000)}s allowed for it. ` +
          `Try again, or download the recording and upload it as an audio file.`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_INTERVAL_MS));
    polls += 1;

    const response = await fetch(`${TRANSCRIPT_ENDPOINT}/${encodeURIComponent(jobId)}`, {
      method: "GET",
      headers: { "x-api-key": apiKey },
    });
    if (!response.ok) throw await errorFor(response, "Supadata transcript job status");

    const job = (await response.json()) as SupadataJobResponse;
    if (job.status === "completed" && job.result) {
      console.log(`[supadata] Generated transcript job ${jobId} completed after ${polls} polls`);
      return toTranscriptResult(job.result, "generated", Date.now() - startMs);
    }
    if (job.status === "failed") {
      const detail = job.error?.message || job.error?.details || job.error?.error || "unknown error";
      throw new SupadataError("upstream", `Transcribing this video failed: ${detail}`);
    }
  }
}

/**
 * Fetch a YouTube transcript.
 *
 * Default is the video's own captions — one credit, timestamps included. With
 * `{ generate: true }` Supadata transcribes the audio when there are none,
 * which is billed per minute of video; see the privacy note at the top of this
 * file for why that is opt-in per job rather than a silent fallback.
 */
export async function fetchYoutubeTranscript(
  youtubeUrl: string,
  options: FetchTranscriptOptions = {}
): Promise<TranscriptResult> {
  const apiKey = await requireApiKey();
  const startMs = Date.now();

  // Do NOT pass text=true — we want the segment array so we get timestamps.
  //
  // `mode` is always explicit. It used to be omitted on the native path, back
  // when that path had its own endpoint whose default could only ever be
  // native; on the universal endpoint an omitted mode is the server's default
  // to choose, and the one thing this call must never do by accident is fall
  // through to metered ASR.
  const url = new URL(TRANSCRIPT_ENDPOINT);
  url.searchParams.set("url", youtubeUrl);
  url.searchParams.set("mode", options.generate ? "auto" : "native");

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { "x-api-key": apiKey },
  });

  if (!response.ok || response.status === 206) {
    throw await errorFor(response, "Supadata transcript fetch");
  }

  const data = (await response.json()) as SupadataTranscriptResponse;
  if (isTranscriptUnavailable(response, data)) {
    throw new SupadataError("transcript-unavailable", "This video has no captions available.");
  }

  // Long videos transcribe asynchronously: Supadata answers with a job id.
  if (typeof data.jobId === "string" && data.jobId) {
    const timeBudgetMs = options.timeBudgetMs ?? 300_000;
    console.log(
      `[supadata] Transcript generation queued as job ${data.jobId}; ` +
        `polling for up to ${Math.round(timeBudgetMs / 1000)}s`
    );
    return pollTranscriptJob(apiKey, data.jobId, startMs, timeBudgetMs);
  }

  return toTranscriptResult(data, options.generate ? "generated" : "native", Date.now() - startMs);
}
