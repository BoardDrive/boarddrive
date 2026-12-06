/**
 * Bounded streaming for chat completions.
 *
 * Streaming is not an optimisation here, it is a requirement. Anthropic — which
 * the gateway routes to — does not serve a non-streaming request whose
 * `max_tokens` implies more than roughly ten minutes of generation, and minutes
 * generation asks for 60k output tokens. The request simply blocks. That is the
 * shape of the incident this module was written for: a `legal` minutes run
 * logged "Generating legal minutes", then nothing at all until the platform
 * killed the function 800 seconds later. No usage line, no error, no failure
 * email, and a job row left in PROCESSING forever.
 *
 * A stream fixes the blocking, and two guards make the failure modes visible:
 *
 *   - a wall-clock budget, so the call ends while the caller still has time to
 *     record the failure and email the requester, and
 *   - a stall detector, because a connection that dies mid-generation would
 *     otherwise sit there until the budget ran out.
 *
 * The stall detector only starts counting after the first chunk carrying real
 * output (non-empty `delta.content`) arrives — not the first chunk of any
 * kind. Time to first *content* token is not the same signal as a gap between
 * content chunks: a model reasoning over a long transcript can legitimately
 * stay silent for minutes before emitting anything, and that silence is real
 * work, not a dead connection — only the overall budget should bound it.
 *
 * This distinction mattered in practice, twice. The first cut armed the timer
 * on the first chunk of any kind, which is wrong whenever the stream opens
 * with a metadata-only chunk (a bare `role: "assistant"` delta, no content) —
 * that chunk arrives almost immediately, arms the clock, and then the model's
 * actual silent thinking time runs the same 90s out. A live run reproduced
 * this exactly: "provider stopped sending data for 90.0s. 0 characters had
 * been received" — meaning no content chunk ever arrived, so a content-gated
 * arm could not have fired here at all. Gating on real content, not just any
 * chunk, is what makes that failure mode structurally impossible rather than
 * just less likely.
 *
 * Both guards abort the request and raise `AiTimeoutError` with what was
 * received so far, so the logs say how far the generation got.
 */
import OpenAI from "openai";
import { AiTimeoutError, formatSeconds } from "./deadline";

/** Abort a stream that goes quiet for this long. */
const DEFAULT_STALL_TIMEOUT_MS = 90_000;

/** How often to log progress while a long stream is running. */
const PROGRESS_LOG_INTERVAL_MS = 30_000;

export interface StreamedCompletion {
  text: string;
  finishReason: string | null;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number } | null;
    completion_tokens_details?: { reasoning_tokens?: number } | null;
  };
}

/**
 * Structural rather than `err instanceof OpenAI.BadRequestError`: that check
 * silently returns false whenever the SDK is loaded twice (bundler duplication,
 * ESM/CJS interop), and a false negative here means the request is abandoned
 * instead of retried. The status code is what we actually care about.
 */
export function isBadRequest(err: unknown): boolean {
  return (
    err instanceof OpenAI.BadRequestError ||
    (typeof err === "object" && err !== null && (err as { status?: unknown }).status === 400)
  );
}

export interface StreamChatOptions {
  /** Used in logs and in the timeout message the requester ends up reading. */
  label: string;
  /** Wall-clock ceiling for the whole generation. */
  timeoutMs: number;
  /** Override the gap-between-chunks ceiling. */
  stallMs?: number;
  /**
   * Called with the full accumulated text after every chunk that carried
   * content, for callers that can act on a partial answer — the quality
   * review parses finished findings out of the buffer and forwards them to
   * the browser as they appear. Must not throw: it runs inside the read loop,
   * so an exception here would abandon a generation that is going fine.
   */
  onText?: (text: string) => void;
}

export async function streamChatCompletion(
  client: OpenAI,
  body: Omit<OpenAI.ChatCompletionCreateParamsStreaming, "stream" | "stream_options">,
  opts: StreamChatOptions
): Promise<StreamedCompletion> {
  const stallMs = opts.stallMs ?? DEFAULT_STALL_TIMEOUT_MS;
  const controller = new AbortController();
  let abortedBy: "deadline" | "stall" | null = null;

  const budgetTimer = setTimeout(() => {
    abortedBy = "deadline";
    controller.abort();
  }, opts.timeoutMs);
  // Not armed until the first chunk carrying real content arrives — see the
  // file header. Before that, `budgetTimer` above is the only bound on how
  // long the model may stay silent while reasoning, and a metadata-only
  // leading chunk (role marker, empty delta) does not count as content.
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const armStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      abortedBy = "stall";
      controller.abort();
    }, stallMs);
  };

  const startMs = Date.now();
  let text = "";
  let finishReason: string | null = null;
  let usage: StreamedCompletion["usage"];
  let nextProgressLogAt = startMs + PROGRESS_LOG_INTERVAL_MS;

  const timeoutError = () =>
    new AiTimeoutError(
      `${opts.label} was cancelled after ${formatSeconds(Date.now() - startMs)} because ` +
        (abortedBy === "stall"
          ? `the provider stopped sending data for ${formatSeconds(stallMs)}`
          : `it exceeded its ${formatSeconds(opts.timeoutMs)} budget`) +
        `. ${text.length.toLocaleString()} characters had been received.`,
      abortedBy ?? "deadline"
    );

  // maxRetries 0: a retry restarts the generation from zero with the budget
  // already half spent — the SDK's default of 2 is how a 600s stall becomes a
  // 30-minute one. The SDK timeout sits just past ours so our abort wins the
  // race and the caller gets the specific message, not a connection error.
  const requestOptions = {
    signal: controller.signal,
    timeout: opts.timeoutMs + 5_000,
    maxRetries: 0,
  };
  const openStream = (includeUsage: boolean) =>
    client.chat.completions.create(
      includeUsage
        ? { ...body, stream: true as const, stream_options: { include_usage: true } }
        : { ...body, stream: true as const },
      requestOptions
    );

  try {
    let stream;
    try {
      stream = await openStream(true);
    } catch (err) {
      // `stream_options` is standard OpenAI, but all it buys is token counts in
      // the logs. If a gateway or upstream provider rejects it, drop it rather
      // than lose the generation over an accounting field.
      if (abortedBy || !isBadRequest(err)) throw err;
      console.warn(
        `[ai-stream] ${opts.label}: gateway rejected stream_options — ` +
          `retrying without usage accounting`
      );
      // No armStallTimer() here either — still pre-first-chunk, still only
      // bounded by the overall budget.
      stream = await openStream(false);
    }

    let sawContent = false;
    for await (const chunk of stream) {
      const choice = chunk.choices?.[0];
      const delta = choice?.delta as { content?: string | null } | undefined;
      if (delta?.content) {
        text += delta.content;
        sawContent = true;
        if (opts.onText) {
          try {
            opts.onText(text);
          } catch (err) {
            // A consumer that cannot keep up must not cost us the generation.
            console.error(`[ai-stream] ${opts.label}: onText consumer threw:`, err);
          }
        }
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (chunk.usage) usage = chunk.usage;

      // Gate on real content, not "any chunk" — a leading metadata-only
      // chunk (role marker, empty delta) must not start the clock, or the
      // model's genuine thinking silence right after it reads as a stall.
      // Once content has started, every subsequent chunk (including a
      // trailing finish_reason/usage-only one) still refreshes the window.
      if (sawContent) armStallTimer();

      if (Date.now() >= nextProgressLogAt) {
        nextProgressLogAt = Date.now() + PROGRESS_LOG_INTERVAL_MS;
        console.log(
          `[ai-stream] ${opts.label} — ${text.length.toLocaleString()} chars after ` +
            `${formatSeconds(Date.now() - startMs)} (budget ${formatSeconds(opts.timeoutMs)})`
        );
      }
    }

    // An aborted stream does NOT reliably throw. When the abort lands while we
    // are idle waiting on the next chunk, the iterator simply finishes and we
    // fall out of the loop holding a partial answer — which for minutes would
    // mean shipping a truncated legal record as if it were complete. So the
    // abort flag, not the exception, is what decides whether this succeeded.
    if (abortedBy) throw timeoutError();

    if (!finishReason) {
      console.warn(
        `[ai-stream] ${opts.label}: stream ended without a finish_reason after ` +
          `${text.length.toLocaleString()} chars — output may be incomplete`
      );
    }

    return { text, finishReason, usage };
  } catch (err) {
    if (abortedBy) throw timeoutError();
    throw err;
  } finally {
    clearTimeout(budgetTimer);
    if (stallTimer) clearTimeout(stallTimer);
  }
}
