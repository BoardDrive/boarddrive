/** Interactive assistants: help answers and ranking, document questions, the command bar, meeting matching, voice page checks, policy answers, email intake. */
import { getPlatformSetting } from "@/lib/settings";
import { isAiEnabled } from "@/lib/ai-settings";
import { getPrompt } from "./prompts";
import { buildHelpMessages, parseHelpStreamAnswer, splitHelpStream } from "./help-shared";
import { buildCommandMessages, parseCommandOutput } from "./command-shared";
import type { PolicyCompletionRequest } from "./policy-shared";
import type { HelpAnswer, HelpQuestionContext } from "./help-shared";
import {
  buildHelpRankRequest,
  parseHelpRankResponse,
  type HelpRankContext,
  type HelpRanking,
} from "./help-rank-shared";
import type { CommandInterpretContext, CommandInterpretation } from "./command-shared";
import {
  buildMeetingMatchRequest,
  parseMeetingMatchResponse,
  type MeetingMatchCandidate,
  type MeetingMatchSubject,
} from "./meeting-match-shared";
import {
  batchPages,
  buildPageCheckRequest,
  parsePageCheckResponse,
  type PageCheckContext,
} from "./page-rank-shared";
import { estimateCostUsd } from "@/lib/ai-pricing";
import type { AiFeature } from "./reporting-tags";
import type { PolicyAnswerMeta } from "@/lib/policies/types";
import { isBadRequest, streamChatCompletion } from "./stream";
import {
  buildAgendaIntakeMessages,
  parseAgendaIntakeResponse,
  type AgendaIntakeDraft,
  type AgendaIntakeRequest,
} from "./agenda-intake-shared";
import {
  buildDocumentChatMessages,
  parseDocumentChatAnswer,
  type DocumentChatAnswer,
  type DocumentChatContext,
} from "./document-chat-shared";
import {
  buildPrivacyDecisionRequest,
  parsePrivacyDecisionResponse,
  type PrivacyDecision,
} from "@/lib/attachments/sensitivity";
import {
  getDecisionModel,
  NO_REASONING_PROVIDER_OPTIONS,
  getClient,
  getModels,
  gatewayOptions,
  stripCodeFences,
  logUsage,
  messageText,
} from "./gateway";

/** Wall-clock ceiling for one help answer — well under the route's maxDuration
 *  so a timeout still leaves time to record the fallback message. */
const HELP_TIME_BUDGET_MS = 25_000;

/**
 * Answers a help question, streaming the prose as it generates.
 *
 * `onAnswerText`, when given, is called with the answer text safe to show so
 * far — cumulative, not a delta, so a caller can just replace what it is
 * rendering with each call. It never includes the trailing citation marker or
 * JSON (see splitHelpStream in help-shared.ts): those only exist once the
 * generation is complete, so the panel gets prose to read immediately and the
 * citations once the full answer has been parsed.
 *
 * Streaming is what makes onAnswerText possible; falling back to a single
 * blocking call when a gateway rejects the streaming request (same pattern as
 * runFeedbackPass) just costs that one turn the streaming benefit, not the
 * answer itself.
 */
export async function answerHelpQuestion(
  ctx: HelpQuestionContext,
  onAnswerText?: (text: string) => void
): Promise<HelpAnswer | null> {
  try {
    const [basePrompt, client, { modelHelp, maxTokens }] = await Promise.all([
      getPrompt("help_assistant"),
      getClient(),
      getModels(),
    ]);
    const { system, messages } = buildHelpMessages(ctx, basePrompt);

    const body = {
      model: modelHelp,
      max_tokens: Math.min(maxTokens, 1024),
      temperature: 0.2,
      messages: [{ role: "system" as const, content: system }, ...messages],
      ...(await gatewayOptions("help", modelHelp)),
    };

    const startMs = Date.now();
    let raw: string;
    try {
      const streamed = await streamChatCompletion(client, body, {
        label: "Help answer",
        timeoutMs: HELP_TIME_BUDGET_MS,
        onText: (text) => onAnswerText?.(splitHelpStream(text).safeAnswer),
      });
      logUsage("Help answer", startMs, streamed.usage);
      raw = streamed.text;
    } catch (err) {
      if (!isBadRequest(err)) throw err;
      console.warn(
        "[openai-compat] Help answer: gateway rejected the streaming request — " +
          "falling back to a single blocking call"
      );
      const response = await client.chat.completions.create(body, {
        timeout: HELP_TIME_BUDGET_MS,
        maxRetries: 0,
      });
      logUsage("Help answer, non-streaming", startMs, response.usage);
      raw = response.choices[0]?.message?.content ?? "";
    }

    return parseHelpStreamAnswer(raw, new Set(ctx.topics.map((t) => t.id)));
  } catch (err) {
    console.error("[openai-compat] answerHelpQuestion failed:", err);
    return null;
  }
}

/**
 * Read the settings a help question needs — AI switch, models, the
 * `help_assistant` prompt, the ranker model and gateway key — into this
 * instance's settings cache, ahead of the question. Makes no model call.
 */
export async function warmHelpAnswer(): Promise<void> {
  await Promise.all([
    isAiEnabled(),
    getModels(),
    getPrompt("help_assistant"),
    getDecisionModel(),
    getPlatformSetting("aiApiKey"),
  ]);
}

/**
 * The gateway's TypeSafe endpoint. Not OpenAI-compatible — a decision model
 * answers typed questions rather than generating text — so it is called with
 * `fetch` here instead of through `getClient()`, and has to repeat the two
 * things that function guarantees: the AI switch, and the gateway key.
 */
const TYPESAFE_SYSTEMONE_URL = "https://ai-gateway.vercel.sh/typesafe/v1/systemone";

/** A decision model answers in well under a second. Anything slower costs the
 *  help panel more than keyword order does, so give up and use that. */
const HELP_RANK_TIMEOUT_MS = 4_000;

/**
 * Scores the help corpus by how likely each guide is to answer the question,
 * using the platform's decision model (`getDecisionModel()`, default
 * `typesafe-ai/jev`).
 *
 * Returns null on any failure: the route then keeps its keyword ranking. It
 * never throws: a ranking is an improvement to the answer, never a
 * precondition for one.
 *
 * Carries both privacy flags through `gatewayOptions()` like every other call
 * in this file. The TypeSafe endpoint takes `providerOptions` in the same body
 * position as the OpenAI-compatible ones.
 */
export async function rankHelpTopics(ctx: HelpRankContext): Promise<HelpRanking | null> {
  if (ctx.topics.length === 0) return null;
  try {
    const model = await getDecisionModel();
    if (!(await isAiEnabled())) return null;
    const apiKey = await getPlatformSetting("aiApiKey");
    if (!apiKey) return null;

    const body = {
      model,
      ...buildHelpRankRequest(ctx),
      ...(await gatewayOptions("help-ranking", model)),
    };

    const startMs = Date.now();
    const res = await fetch(TYPESAFE_SYSTEMONE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HELP_RANK_TIMEOUT_MS),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      console.error(`[openai-compat] rankHelpTopics: gateway returned ${res.status}: ${detail}`);
      return null;
    }
    const json = (await res.json()) as { usage?: { input_tokens?: number; output_tokens?: number } };
    logUsage("Help ranking", startMs, {
      prompt_tokens: json.usage?.input_tokens,
      completion_tokens: json.usage?.output_tokens,
    });

    const ranking = parseHelpRankResponse(json, new Set(ctx.topics.map((t) => t.id)));
    if (!ranking) console.error("[openai-compat] rankHelpTopics: response had no usable ranking");
    return ranking;
  } catch (err) {
    console.error("[openai-compat] rankHelpTopics failed:", err);
    return null;
  }
}

/**
 * A caller on a phone briefing is waiting in silence behind "let me check".
 * Each batch runs in parallel and Jev answers in well under a second, so this
 * only bounds a slow or stuck request.
 */
const PAGE_CHECK_TIMEOUT_MS = 8_000;

/**
 * For each page, the probability that it answers the question, from the
 * platform decision model (`aiModelDecision`, default `typesafe-ai/jev`).
 * Pages go in parallel batches (page-rank-shared.ts). Used for documents too
 * long to read whole by the phone briefing's find_in_document tool and by
 * "Ask this document" (src/ee/documents/document-pages.ts).
 *
 * A failed batch just leaves its pages unscored; returns null only when no
 * batch produced a score, so the caller falls back to keyword order. Page
 * text must already be redacted.
 */
export async function checkDocumentPages(
  ctx: PageCheckContext,
  /** Usage tag: the phone briefing's search or the file viewer's Ask tab. */
  feature: AiFeature = "phone-document-search"
): Promise<Map<number, number> | null> {
  if (ctx.pages.length === 0) return null;
  try {
    if (!(await isAiEnabled())) return null;
    const [model, apiKey] = await Promise.all([
      getDecisionModel(),
      getPlatformSetting("aiApiKey"),
    ]);
    if (!apiKey) return null;
    const options = await gatewayOptions(feature, model);

    const startMs = Date.now();
    const results = await Promise.all(
      batchPages(ctx.pages).map(async (pages) => {
        try {
          const res = await fetch(TYPESAFE_SYSTEMONE_URL, {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model,
              ...buildPageCheckRequest({ ...ctx, pages }),
              ...options,
            }),
            signal: AbortSignal.timeout(PAGE_CHECK_TIMEOUT_MS),
          });
          if (!res.ok) {
            const detail = (await res.text().catch(() => "")).slice(0, 300);
            console.error(`[openai-compat] checkDocumentPages: gateway returned ${res.status}: ${detail}`);
            return null;
          }
          const json = (await res.json()) as { usage?: { input_tokens?: number } };
          return {
            scores: parsePageCheckResponse(json, pages.map((p) => p.num)),
            inputTokens: json.usage?.input_tokens ?? 0,
          };
        } catch (err) {
          console.error("[openai-compat] checkDocumentPages batch failed:", err);
          return null;
        }
      })
    );

    const scores = new Map<number, number>();
    let inputTokens = 0;
    for (const r of results) {
      inputTokens += r?.inputTokens ?? 0;
      for (const [num, p] of r?.scores ?? []) scores.set(num, p);
    }
    logUsage(`Document page check (${ctx.pages.length} pages)`, startMs, {
      prompt_tokens: inputTokens,
      completion_tokens: 0,
    });
    if (scores.size === 0) {
      console.error("[openai-compat] checkDocumentPages: no batch returned usable scores");
      return null;
    }
    return scores;
  } catch (err) {
    console.error("[openai-compat] checkDocumentPages failed:", err);
    return null;
  }
}

/** A person is watching "Reading the document…": give up well before they do. */
const DOCUMENT_CHAT_TIMEOUT_MS = 45_000;

/**
 * Answer one question about one attachment from its redacted pages ("Ask this
 * document", src/ee/documents/ask-document.ts). On the general model with
 * reasoning off — the answer is a few sentences read straight off the pages,
 * and a reader is waiting. Returns null on any failure; the caller says so.
 */
export async function answerDocumentQuestion(
  ctx: DocumentChatContext
): Promise<DocumentChatAnswer | null> {
  try {
    const [client, { model, maxTokens }] = await Promise.all([getClient(), getModels()]);
    const startMs = Date.now();
    const response = await client.chat.completions.create(
      {
        model,
        max_tokens: Math.min(maxTokens, 1024),
        temperature: 0.1,
        messages: buildDocumentChatMessages(ctx),
        ...(await gatewayOptions("document-chat", model, undefined, NO_REASONING_PROVIDER_OPTIONS)),
      },
      { timeout: DOCUMENT_CHAT_TIMEOUT_MS, maxRetries: 0 }
    );
    logUsage("Document question", startMs, response.usage);
    const text = messageText(response.choices[0]?.message).trim();
    if (!text) return null;
    return parseDocumentChatAnswer(text, ctx.pages.map((p) => p.num));
  } catch (err) {
    console.error("[openai-compat] answerDocumentQuestion failed:", err);
    return null;
  }
}

/**
 * Runs after the upload's response is sent, so nobody waits on it; this only
 * bounds a stuck request. A 30,000-character document is ~8k tokens.
 */
const PRIVACY_CHECK_TIMEOUT_MS = 20_000;

/**
 * Is a person the subject of a confidential record in this attachment? Asked
 * of the platform decision model (`aiModelDecision`, default
 * `typesafe-ai/jev`) — the attachment privacy check beta,
 * src/lib/attachments/sensitivity.ts.
 *
 * `document` and `fileName` must already be redacted. `tenantId` is explicit:
 * this runs after the upload's response, outside any reliance on ambient
 * request state, and with no district `isAiEnabled` reads as on.
 *
 * Returns null — never throws — on any failure. The caller records that as
 * "not checked", which still stops at publish: a failed check must not read as
 * a clean one.
 */
export async function checkAttachmentPrivacy(ctx: {
  fileName: string;
  document: string;
  tenantId: string;
}): Promise<PrivacyDecision | null> {
  try {
    if (!(await isAiEnabled(ctx.tenantId))) return null;
    const [model, apiKey] = await Promise.all([
      getDecisionModel(),
      getPlatformSetting("aiApiKey"),
    ]);
    if (!apiKey) return null;

    const startMs = Date.now();
    const res = await fetch(TYPESAFE_SYSTEMONE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        ...buildPrivacyDecisionRequest({ fileName: ctx.fileName, document: ctx.document }),
        ...(await gatewayOptions("attachment-privacy-check", model)),
      }),
      signal: AbortSignal.timeout(PRIVACY_CHECK_TIMEOUT_MS),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      console.error(`[openai-compat] checkAttachmentPrivacy: gateway returned ${res.status}: ${detail}`);
      return null;
    }
    const json = (await res.json()) as { usage?: { input_tokens?: number; output_tokens?: number } };
    logUsage("Attachment privacy check", startMs, {
      prompt_tokens: json.usage?.input_tokens,
      completion_tokens: json.usage?.output_tokens,
    });
    const decision = parsePrivacyDecisionResponse(json);
    if (!decision) console.error("[openai-compat] checkAttachmentPrivacy: response had no usable answer");
    return decision;
  } catch (err) {
    console.error("[openai-compat] checkAttachmentPrivacy failed:", err);
    return null;
  }
}

/** One request carries every candidate; Jev answers in well under a second. */
const MEETING_MATCH_TIMEOUT_MS = 6_000;

/**
 * For each candidate, the probability that it is the same kind of meeting as
 * `current`, from the platform decision model (`aiModelDecision`, default
 * `typesafe-ai/jev`). The first-line picker for Quality Review's precedent
 * meetings; null — never a throw — on any failure, which sends the caller to
 * the title and layout matcher in similar-meetings.ts. Sees titles and section
 * titles only.
 */
export async function scoreSimilarMeetings(
  current: MeetingMatchSubject,
  candidates: MeetingMatchCandidate[]
): Promise<Map<string, number> | null> {
  if (candidates.length === 0) return null;
  try {
    if (!(await isAiEnabled())) return null;
    const [model, apiKey] = await Promise.all([
      getDecisionModel(),
      getPlatformSetting("aiApiKey"),
    ]);
    if (!apiKey) return null;

    const startMs = Date.now();
    const res = await fetch(TYPESAFE_SYSTEMONE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        ...buildMeetingMatchRequest(current, candidates),
        ...(await gatewayOptions("meeting-match", model)),
      }),
      signal: AbortSignal.timeout(MEETING_MATCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      console.error(`[openai-compat] scoreSimilarMeetings: gateway returned ${res.status}: ${detail}`);
      return null;
    }
    const json = (await res.json()) as { usage?: { input_tokens?: number; output_tokens?: number } };
    logUsage("Similar meeting match", startMs, {
      prompt_tokens: json.usage?.input_tokens,
      completion_tokens: json.usage?.output_tokens,
    });
    const scores = parseMeetingMatchResponse(json, candidates);
    if (!scores) console.error("[openai-compat] scoreSimilarMeetings: response had no usable scores");
    return scores;
  } catch (err) {
    console.error("[openai-compat] scoreSimilarMeetings failed:", err);
    return null;
  }
}

/**
 * Read one typed sentence as a command from the closed registry.
 *
 * Runs at temperature 0 on the lite model (`modelCommand` is `modelLite`):
 * this is a parsing task with a fixed output shape, not a writing task, and it
 * runs while someone watches a spinner in a side panel.
 *
 * The answer is a *proposal* — the caller resolves it against real rows, gates
 * it, and shows it for confirmation before anything is written — so a wrong
 * reading costs a re-phrase, never a bad row.
 *
 * `validCommands` is the caller's role-filtered verb set. A name outside it
 * comes back as "unknown", so the model cannot widen what this user can reach
 * by naming a verb they were not offered.
 *
 * Returns null when the model is unavailable or answers unusably, which the
 * panel reports as "I didn't understand that" rather than guessing.
 */
export async function interpretCommand(
  ctx: CommandInterpretContext
): Promise<CommandInterpretation | null> {
  try {
    const [basePrompt, client, { modelCommand, maxTokens }] = await Promise.all([
      getPrompt("command_bar"),
      getClient(),
      getModels(),
    ]);
    const { system, messages } = buildCommandMessages(ctx, basePrompt);

    const startMs = Date.now();
    const response = await client.chat.completions.create({
      model: modelCommand,
      max_tokens: Math.min(maxTokens, 512),
      temperature: 0,
      messages: [{ role: "system", content: system }, ...messages],
      // This is a fixed-schema extraction at temperature 0, not a task that
      // benefits from chain-of-thought — the same reasoning generateConsentAction
      // sidesteps by choosing modelLite. The platform may point the lite model
      // at a reasoning-capable one, so thinking is turned off explicitly: a
      // district watching a spinner in a side panel should not pay latency for
      // reasoning a fixed-schema answer never uses. One key per provider the
      // lite model might point at; each provider
      // reads only its own key, so both are harmless no-ops on any other model
      // — see gatewayOptions. Google included for the same reason as the
      // attachment-summary call above: a Gemini model has its own reasoning
      // toggle these other two keys don't reach.
      ...(await gatewayOptions("command-bar", modelCommand, undefined, {
        anthropic: { thinking: { type: "disabled" } },
        openai: { reasoningEffort: "none" },
        google: { thinkingConfig: { thinkingBudget: 0 } },
      })),
    });
    logUsage("Command interpret", startMs, response.usage);

    // Same reasoning-model quirk the minutes date check handles: some providers
    // put the answer in reasoning_content when the token budget runs out first.
    const text = messageText(response.choices[0]?.message);

    const steps = parseCommandOutput(text, new Set(ctx.verbs.map((v) => v.id)));
    if (!steps) return null;

    // Reported to the panel, not just logged: the card names the model, the
    // wait and the price, so a district can see what asking costs where they
    // are doing the asking. Timed to the parsed answer rather than to the HTTP
    // response, because what is being reported is how long the person waited.
    const inputTokens = response.usage?.prompt_tokens;
    const outputTokens = response.usage?.completion_tokens;
    return {
      steps,
      meta: {
        model: modelCommand,
        durationMs: Date.now() - startMs,
        ...(typeof inputTokens === "number" ? { inputTokens } : {}),
        ...(typeof outputTokens === "number" ? { outputTokens } : {}),
        costUsd: estimateCostUsd(modelCommand, { inputTokens, outputTokens }),
      },
    };
  } catch (err) {
    console.error("[openai-compat] interpretCommand failed:", err);
    return null;
  }
}

/**
 * Generic completion for the policy library (heading detection + Q&A). See
 * ./policy-shared.ts for why this is one generic entry point rather than two
 * task-specific ones.
 */
/** Wall-clock ceiling for one streamed policy call — under the ask route's
 *  120s maxDuration, leaving room for retrieval and the history save. */
const POLICY_TIME_BUDGET_MS = 90_000;

/**
 * As `completePolicyPrompt`, but also hands back what the call cost — model,
 * wall time, tokens and estimated price — so the Library can show the same
 * provenance line under an answer that the command panel shows under a
 * reading. The plain variant below stays for callers that only want the text.
 *
 * `onText`, when given, streams the call via streamChatCompletion instead of
 * a single blocking request — same tradeoff answerHelpQuestion makes: a
 * caller with nothing to show mid-generation (the heading-detection pass)
 * just omits it and pays nothing extra, while Q&A gets prose on screen as it
 * writes. Falls back to one blocking call if the gateway rejects the
 * streaming request.
 */
export async function completePolicyPromptWithMeta(
  req: PolicyCompletionRequest,
  onText?: (text: string) => void
): Promise<{ text: string; meta: PolicyAnswerMeta } | null> {
  try {
    const [client, { model, modelLite, maxTokens }] = await Promise.all([
      getClient(),
      getModels(),
    ]);
    const modelName = req.tier === "full" ? model : modelLite;

    const body = {
      model: modelName,
      max_tokens: Math.min(maxTokens, req.maxOutputTokens),
      temperature: 0.1,
      messages: [
        { role: "system" as const, content: req.system },
        { role: "user" as const, content: req.user },
      ],
      ...(await gatewayOptions(req.feature, modelName)),
    };

    const startMs = Date.now();
    let text: string;
    let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
    if (onText) {
      try {
        const streamed = await streamChatCompletion(client, body, {
          label: req.label,
          timeoutMs: POLICY_TIME_BUDGET_MS,
          onText,
        });
        logUsage(req.label, startMs, streamed.usage);
        text = streamed.text.trim();
        usage = streamed.usage;
      } catch (err) {
        if (!isBadRequest(err)) throw err;
        console.warn(
          `[openai-compat] ${req.label}: gateway rejected the streaming request — ` +
            `falling back to a single blocking call`
        );
        const response = await client.chat.completions.create(body, {
          timeout: POLICY_TIME_BUDGET_MS,
          maxRetries: 0,
        });
        logUsage(`${req.label}, non-streaming`, startMs, response.usage);
        text = response.choices[0]?.message?.content?.trim() ?? "";
        usage = response.usage;
      }
    } else {
      const response = await client.chat.completions.create(body);
      logUsage(req.label, startMs, response.usage);
      // Same reasoning-model quirk generateConsentAction handles: some
      // providers put the answer in reasoning_content when the budget runs
      // out first. Only reachable non-streaming — a streamed response never
      // carries this field, see ai/stream.ts.
      text = messageText(response.choices[0]?.message);
      usage = response.usage;
    }
    if (!text) return null;

    const inputTokens = usage?.prompt_tokens;
    const outputTokens = usage?.completion_tokens;
    return {
      text: stripCodeFences(text),
      meta: {
        model: modelName,
        durationMs: Date.now() - startMs,
        inputTokens,
        outputTokens,
        costUsd: estimateCostUsd(modelName, { inputTokens, outputTokens }),
      },
    };
  } catch (err) {
    console.error(`[openai-compat] completePolicyPrompt (${req.label}) failed:`, err);
    return null;
  }
}

export async function completePolicyPrompt(
  req: PolicyCompletionRequest
): Promise<string | null> {
  return (await completePolicyPromptWithMeta(req))?.text ?? null;
}

/**
 * Read an emailed note into agenda item fields.
 *
 * Lite model, low temperature, small output: this is an extraction task with a
 * fixed answer shape, not a writing task. Returns null on any failure — the
 * caller in `src/lib/agenda-intake/intake.ts` replies to the sender saying the
 * note could not be read, which is a better outcome than a guessed agenda item
 * appearing on a board agenda.
 *
 * `tenantId` is required rather than optional: the only caller is a webhook,
 * which has no request context for `getPrompt` to fall back on, and a district
 * that has customized this prompt must get its own.
 */
export async function parseAgendaIntake(
  request: AgendaIntakeRequest,
  tenantId: string
): Promise<AgendaIntakeDraft | null> {
  try {
    const [systemPrompt, client, { modelLite }] = await Promise.all([
      getPrompt("agenda_intake", tenantId),
      getClient(tenantId),
      getModels(),
    ]);

    const startMs = Date.now();
    const response = await client.chat.completions.create({
      model: modelLite,
      max_tokens: 1000,
      temperature: 0.1,
      messages: buildAgendaIntakeMessages(systemPrompt, request),
      ...(await gatewayOptions("agenda-intake", modelLite)),
    });
    logUsage("Agenda intake", startMs, response.usage);

    const raw = response.choices[0]?.message?.content?.trim();
    if (!raw) return null;
    return parseAgendaIntakeResponse(stripCodeFences(raw));
  } catch (err) {
    console.error("[openai-compat] parseAgendaIntake failed:", err);
    return null;
  }
}
