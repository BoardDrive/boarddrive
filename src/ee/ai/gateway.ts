/**
 * The one path to the Vercel AI Gateway: client, model settings, and the
 * request options every call must carry (zero data retention, no training,
 * usage attribution, dispatch audit). Every model call in src/ee/ai goes
 * through `gatewayOptions` — see its comment and ./openai-compat.ts.
 */
import OpenAI from "openai";
import { getPlatformSetting } from "@/lib/settings";
import { AiDisabledError, isAiEnabled } from "@/lib/ai-settings";
import { resolveGatewayCredential } from "@/lib/ai-credentials";
import { buildGatewayReporting, type AiFeature } from "./reporting-tags";
import { noteAiDispatch } from "./dispatch";
import { AI_PROVIDER_DEFAULTS } from "./provider-defaults";

const GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";

/**
 * Bring-your-own provider (self-hosted deployments). `AI_BASE_URL` names any
 * OpenAI-compatible endpoint the district holds its own key for — OpenAI,
 * Azure OpenAI, a regional or on-prem server. Unset, everything goes through
 * the Vercel AI Gateway as before.
 *
 * What changes when it is set, and why it is acceptable here: the gateway's
 * `zeroDataRetention` / `disallowPromptTraining` flags are a request to
 * *Vercel's router* and mean nothing to another endpoint, so they are not sent
 * (an unknown field can 400). The retention terms are then whatever the
 * district's own agreement with that provider says — a choice the district
 * makes with its own key, not one this platform makes for it. That is why this
 * is an explicit deployment-level opt-in and not a per-district setting, and why
 * it is never inferred. Model ids are the district's too: set `AI_MODEL` and the
 * other `AI_MODEL_*` slots to names that endpoint serves (the defaults are
 * gateway-style `vendor/model` ids).
 */
export function customAiBaseUrl(): string | null {
  const url = process.env.AI_BASE_URL?.trim();
  return url ? url.replace(/\/+$/, "") : null;
}

const BASE_URL = GATEWAY_BASE_URL;

export const DEFAULT_MODELS = AI_PROVIDER_DEFAULTS.vercel;

/**
 * Ceiling for a single gateway request, and the number of automatic retries.
 *
 * The SDK's own defaults are 600s and 2 retries — i.e. up to 30 minutes of
 * silent blocking, longer than any route's `maxDuration`. A request that hits
 * that path never logs anything and never returns; the platform kills the
 * function first. Every route here finishes well inside 240s, and the one that
 * legitimately runs longer (minutes generation) streams and passes its own
 * budget per request.
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 240_000;

const DEFAULT_MAX_RETRIES = 1;

/**
 * The single choke point for every model call in the application.
 *
 * The `aiEnabled` check lives HERE, not only in the routes, because route-level
 * checks are a promise that every future feature will remember to make one. A
 * district that switches AI off is making a statement it should be able to
 * rely on, so the guarantee is placed where it cannot be bypassed: no client,
 * no call. Routes still check separately, but for a clean 403 rather than for
 * safety.
 */
export async function getClient(tenantId?: string | null): Promise<OpenAI> {
  // With no tenant, `isAiEnabled` finds none and answers "on" — right for a
  // platform-level call, wrong for one made for a district from somewhere with
  // no request. Callers in that position pass the district.
  if (!(await isAiEnabled(tenantId))) {
    throw new AiDisabledError();
  }
  const cred = await resolveGatewayCredential();
  if (!cred) throw new AiDisabledError("AI isn't set up on this deployment");
  return new OpenAI({
    apiKey: cred.token,
    ...(cred.method === "oidc" ? { defaultHeaders: { "ai-gateway-auth-method": "oidc" } } : {}),
    baseURL: customAiBaseUrl() ?? BASE_URL,
    timeout: DEFAULT_REQUEST_TIMEOUT_MS,
    maxRetries: DEFAULT_MAX_RETRIES,
  });
}

export async function getModels(): Promise<{
  model: string;
  modelLite: string;
  modelHelp: string;
  modelCommand: string;
  modelNaming: string;
  maxTokens: number;
}> {
  const [model, modelLite] = await Promise.all([
    getPlatformSetting("aiModel"),
    getPlatformSetting("aiModelLite"),
  ]);
  const lite = modelLite || DEFAULT_MODELS.modelLite;
  // Vercel AI Gateway routing to Claude supports up to 64k output tokens.
  return {
    model: model || DEFAULT_MODELS.model,
    modelLite: lite,
    // Help answers, Do It For Me commands and file naming run on the lite
    // model. They each had their own setting once; the platform now chooses
    // two general models (standard and lite), and these names stay so their
    // callers read as what they are.
    modelHelp: lite,
    modelCommand: lite,
    modelNaming: lite,
    maxTokens: 60000,
  };
}

/**
 * The decision model (`aiModelDecision`, default typesafe-ai/jev) behind every
 * call on the gateway's TypeSafe endpoint: help-guide ranking, the phone
 * briefing and Ask-this-document page finder, the Quality Review similar-
 * meetings match, and the attachment privacy check.
 */
export async function getDecisionModel(): Promise<string> {
  return (await getPlatformSetting("aiModelDecision"))?.trim() || DEFAULT_MODELS.modelDecision;
}

/**
 * Applied to every request. Three jobs:
 *
 *  1. Ask the gateway to route only through providers that neither retain nor
 *     train on submitted content. Unconditional by design — see the file header.
 *  2. Attach the attribution (`user` + `tags`) the gateway's usage reporting
 *     slices spend by, so one platform key can still answer "what did this
 *     district cost us, on which feature" — see ./reporting-tags.ts.
 *  3. Record which model this request is about to go out on, for the disclosure
 *     log — see ./dispatch.ts.
 *
 * `model` is a required argument rather than something the caller notes
 * separately, because this function is the one thing every dispatch in this
 * file must call: it carries the privacy flags, so a request that skips it is
 * already broken. Threading the model through the same choke point means a
 * feature added later cannot reach the vendor without its disclosure row
 * knowing which model it reached — it would not compile.
 *
 * The reporting half fails soft: if attribution cannot be resolved the request
 * still goes out, still carrying both privacy flags. An accounting lookup must
 * never be able to fail a district's generation. The dispatch note is recorded
 * before that lookup for the same reason — it is the audit fact, and it must
 * not depend on accounting succeeding.
 */
export async function gatewayOptions(
  feature: AiFeature,
  model: string,
  extraTags?: string[],
  /**
   * Per-provider passthrough merged in beside `gateway`, e.g.
   * `{ anthropic: { thinking: { type: "disabled" } } }`. Each provider only
   * reads its own key here, so this is a silent no-op when `model` routes
   * somewhere else — no gating needed at the call site.
   */
  extraProviderOptions?: Record<string, unknown>
): Promise<object> {
  noteAiDispatch(model);
  // Own provider: no gateway block (see customAiBaseUrl). The disclosure row
  // above still records the model, and the redaction and consent rules, which
  // do not live in this function, still apply.
  if (customAiBaseUrl()) {
    return extraProviderOptions ? { providerOptions: extraProviderOptions } : {};
  }
  let reporting = {};
  try {
    reporting = await buildGatewayReporting(feature, extraTags);
  } catch (err) {
    console.error(`[openai-compat] Failed to build usage reporting for ${feature}:`, err);
  }
  // `providerOptions` goes directly on the request body for the Node/TS
  // OpenAI client — NOT wrapped in `extra_body`. `extra_body` is a
  // Python-OpenAI-SDK convention (a client-side kwarg that library unwraps
  // before serializing); the Node client has no such concept, so a body
  // carrying `{ extra_body: {...} }` sends that literal, meaningless field to
  // the gateway and never delivers `providerOptions` at all — see Vercel's own
  // Node examples: https://vercel.com/docs/ai-gateway/observability-and-spend/custom-reporting
  return {
    providerOptions: {
      gateway: { zeroDataRetention: true, disallowPromptTraining: true, ...reporting },
      ...extraProviderOptions,
    },
  };
}

/**
 * Passthrough for `gatewayOptions` that switches a model's reasoning off, one
 * key per provider a model setting might point at: Anthropic's
 * `thinking.disabled`, OpenAI's `reasoningEffort: none`, Gemini's
 * `thinkingBudget: 0`. Each provider reads only its own key, so the others are
 * no-ops. For short fixed-shape answers (a file name, a one-line description)
 * where thinking adds latency, bills against the same `max_tokens` the answer
 * comes out of, and improves nothing. Not exhaustive: a model family with a
 * reasoning toggle this does not know about still thinks.
 */
export const NO_REASONING_PROVIDER_OPTIONS: Record<string, unknown> = {
  anthropic: { thinking: { type: "disabled" } },
  openai: { reasoningEffort: "none" },
  google: { thinkingConfig: { thinkingBudget: 0 } },
};

/**
 * How hard a reasoning model may think on a minutes call.
 *
 * Sent as the gateway's vendor-neutral `reasoning.effort`, which the gateway
 * maps onto each provider's own control (Anthropic thinking effort, OpenAI
 * reasoning effort, Gemini thinking level). A fixed thinking-token budget is
 * not an option: current Anthropic models reject `budget_tokens` outright.
 *
 * Why this exists: production minutes runs spent 39,000–43,000 of their
 * 60,000 output tokens on hidden reasoning. One LHS run used all 60,000 and
 * was truncated, failing the job; the section calls of the segmented path
 * spent up to 404 of 540 seconds thinking before writing a word. Minutes are
 * transcription-to-record extraction — they do not get better with that much
 * deliberation, and the reasoning bills against the same ceiling the minutes
 * come out of.
 */
export type MinutesReasoningEffort = "low" | "medium" | "high";

export function reasoningOptions(effort: MinutesReasoningEffort): object {
  return { reasoning: { effort } };
}

export function stripCodeFences(text: string): string {
  let t = text.trim();
  if (t.startsWith("```json")) t = t.slice(7);
  else if (t.startsWith("```html")) t = t.slice(7);
  else if (t.startsWith("```")) t = t.slice(3);
  if (t.endsWith("```")) t = t.slice(0, -3);
  return t.trim();
}

/**
 * `JSON.parse` for a model response, tolerant of a conversational wrapper.
 *
 * `stripCodeFences` handles a fenced block, which is how the Anthropic models
 * this codebase defaults to usually answer. It does not handle "Sure — here's
 * the JSON:" before the object, or a sentence after it, which is a far more
 * common habit in smaller and open-weight models. No call here sets
 * `response_format`, so nothing at the protocol level rules that out.
 *
 * Falls back to the outermost `{…}` span, which is unambiguous for the caller
 * it was added for: `nameFromTypedDescription` asks for a single flat object
 * and length-checks both fields afterwards, so a wrong parse still fails the
 * validation rather than producing a bad filename.
 *
 * Throws like `JSON.parse` does when there is nothing parseable, so callers
 * keep their existing try/catch behaviour unchanged.
 */
export function parseJsonObject(raw: string): unknown {
  const text = stripCodeFences(raw);
  try {
    return JSON.parse(text);
  } catch (err) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end <= start) throw err;
    return JSON.parse(text.slice(start, end + 1));
  }
}

/**
 * `completion_tokens` alone hides the failure that matters most here.
 *
 * A reasoning model bills its chain-of-thought as completion tokens but emits
 * none of it in `message.content`, so a call that spends its whole budget
 * thinking and gets cut mid-sentence logs as a perfectly healthy "296 out" —
 * which is exactly how a truncated attachment summary reached production
 * looking, in the logs, like a success. Print the reasoning split and the
 * finish reason so the next one is visible in the line that already exists.
 */
export function logUsage(
  label: string,
  startMs: number,
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number } | null;
    completion_tokens_details?: { reasoning_tokens?: number } | null;
  },
  finishReason?: string | null
) {
  const durationMs = Date.now() - startMs;
  const inp = usage?.prompt_tokens ?? 0;
  const out = usage?.completion_tokens ?? 0;
  const reasoning = usage?.completion_tokens_details?.reasoning_tokens ?? 0;
  const reasoningPart = reasoning > 0 ? ` (${reasoning.toLocaleString()} reasoning)` : "";
  // Always printed, including "0 cached": no call sets a cache hint today, so
  // this line is how we learn whether the gateway caches anything on its own.
  // An absent field (the provider reports none) also reads 0 — the log cannot
  // tell "no hit" from "not reported".
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0;
  const cachedPart = ` (${cached.toLocaleString()} cached)`;
  // "stop" is the uninteresting case; anything else is worth seeing inline.
  const finishPart =
    finishReason && finishReason !== "stop" ? ` | finish_reason=${finishReason}` : "";
  console.log(
    `[openai-compat] ${label} completed in ${(durationMs / 1000).toFixed(1)}s | ` +
      `tokens: ${inp.toLocaleString()} in${cachedPart} / ${out.toLocaleString()} out${reasoningPart}${finishPart}`
  );
}

/**
 * The model's answer from a completion message. Some providers (reasoning
 * models on Groq, among others) put the answer in `reasoning_content` when the
 * token budget runs out before `content` is written, so that is read as a
 * fallback. Empty string when neither has text.
 */
export function messageText(message: unknown): string {
  const msg = message as { content?: string | null; reasoning_content?: string | null } | undefined;
  return msg?.content?.trim() || msg?.reasoning_content?.trim() || "";
}
