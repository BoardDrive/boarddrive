/**
 * Google Gemini embeddings (gemini-embedding-001, truncated to 1024-dim) +
 * Cohere reranking (rerank-v3.5) via the Vercel AI Gateway.
 *
 * Was Voyage (voyage-4 / rerank-2.5) until 2026-09: Voyage stopped exposing a
 * ZDR-eligible / ZDR-attested BYOK route on the gateway, which 400'd every
 * embed/rerank call and took the policy index down. Rather than drop the
 * `zeroDataRetention` requirement for this file (which was the first fix
 * tried), switched to two models the gateway lists as ZDR-eligible under
 * Retrieval, so `gatewayProviderOptions()` below carries the exact same
 * privacy flags as every other model call in the app — see
 * src/ee/ai/openai-compat.ts's header. No policy documents existed yet when
 * this switched (library still in beta), so there was nothing to re-embed
 * under the old Voyage vector space.
 *
 * Gateway model ids follow the `<provider>/<model>` convention already used
 * for chat models in provider-defaults.ts. `outputDimensionality` truncates
 * Gemini's native 3072-dim output to EMBEDDING_DIMENSIONS via Matryoshka
 * representation learning, matching the vector(1024) column — the gateway
 * had a bug silently ignoring this (and `taskType`) entirely, returning full
 * 3072-dim vectors (vercel/ai#8033, #8278), but both are fixed and merged as
 * of the `ai` v6 line this repo is on. If embeddings ever come back the wrong
 * length, check that regression first — the insert will fail loudly with a
 * pgvector dimension mismatch rather than corrupt anything, since a wrong
 * length can never match the column. `taskType` "RETRIEVAL_DOCUMENT" for
 * stored chunks, "RETRIEVAL_QUERY" for searches — the asymmetry is what makes
 * a short question match a long provision.
 *
 * The credential is the same one every other model call uses
 * (`resolveGatewayCredential`) — there is no separate Google/Cohere credential to configure.
 */
import { embed, embedMany, rerank as gatewayRerank, createGateway } from "ai";
import { resolveGatewayCredential } from "@/lib/ai-credentials";
import { buildGatewayReporting, type AiFeature } from "../ai/reporting-tags";

const EMBED_MODEL = "google/gemini-embedding-001";
const RERANK_MODEL = "cohere/rerank-v3.5";

/** Must match the vector(1024) column in the tenant schema. */
export const EMBEDDING_DIMENSIONS = 1024;

/** True when a gateway key is configured — lets callers 503 with a clear message. */
export async function policySearchConfigured(): Promise<boolean> {
  return (await resolveGatewayCredential()) !== null;
}

async function getGateway() {
  const cred = await resolveGatewayCredential();
  if (!cred) {
    throw new Error(
      "AI Gateway key is not configured — set it in Platform Settings → AI & Integrations → LLM Provider (aiApiKey / AI_API_KEY)."
    );
  }
  return createGateway({ apiKey: cred.token, headers: { "ai-gateway-auth-method": cred.method } });
}

/**
 * ZDR/no-training, unconditional — same as every other gateway call in the
 * app (src/ee/ai/openai-compat.ts). Both EMBED_MODEL and RERANK_MODEL are
 * gateway-listed as ZDR-eligible, so this no longer needs the Voyage carve-out
 * the previous version of this file had. Also carries the same district +
 * feature attribution chat completions get — see ai/reporting-tags.ts. Never
 * throws: an accounting lookup must not be able to fail an embedding call.
 */
async function gatewayProviderOptions(feature: AiFeature) {
  let reporting = {};
  try {
    reporting = await buildGatewayReporting(feature);
  } catch (err) {
    console.error(`[embedder] Failed to build usage reporting for ${feature}:`, err);
  }
  return { zeroDataRetention: true, disallowPromptTraining: true, ...reporting };
}

/** Gemini's batchEmbedContents hard-caps a batch at 100 requests (400s above it). */
const EMBED_BATCH = 100;

/**
 * Retries on top of the AI SDK's own backoff. A policy-manual ingest can run
 * hundreds of embedding batches, and the old direct-Voyage client retried up
 * to 5 attempts per batch so one rate-limit blip didn't fail the whole
 * document — matched here rather than accepting the SDK's default of 2.
 */
const EMBED_MAX_RETRIES = 4;

export async function embedTexts(texts: string[]): Promise<number[][]> {
  const [gateway, gatewayOpts] = await Promise.all([
    getGateway(),
    gatewayProviderOptions("policy-index"),
  ]);
  const model = gateway.textEmbeddingModel(EMBED_MODEL);
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const { embeddings } = await embedMany({
      model,
      values: texts.slice(i, i + EMBED_BATCH),
      providerOptions: {
        gateway: gatewayOpts,
        google: { taskType: "RETRIEVAL_DOCUMENT", outputDimensionality: EMBEDDING_DIMENSIONS },
      },
      maxRetries: EMBED_MAX_RETRIES,
    });
    out.push(...embeddings);
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  const [gateway, gatewayOpts] = await Promise.all([
    getGateway(),
    gatewayProviderOptions("policy-ask"),
  ]);
  const { embedding } = await embed({
    model: gateway.textEmbeddingModel(EMBED_MODEL),
    value: text,
    providerOptions: {
      gateway: gatewayOpts,
      google: { taskType: "RETRIEVAL_QUERY", outputDimensionality: EMBEDDING_DIMENSIONS },
    },
    maxRetries: EMBED_MAX_RETRIES,
  });
  return embedding;
}

export interface RerankResult {
  /** Index into the `documents` array passed to rerank(). */
  index: number;
  relevanceScore: number;
}

/**
 * Cross-encoder rerank: scores each document against the query jointly, which
 * orders final results far better than bi-encoder embedding distance alone.
 * Retrieval over-fetches candidates and this picks the truly relevant ones.
 * Returns results sorted by relevance, highest first.
 */
export async function rerank(
  query: string,
  documents: string[],
  topK?: number
): Promise<RerankResult[]> {
  if (documents.length === 0) return [];
  const [gateway, gatewayOpts] = await Promise.all([
    getGateway(),
    gatewayProviderOptions("policy-ask"),
  ]);
  const { ranking } = await gatewayRerank({
    model: gateway.rerankingModel(RERANK_MODEL),
    query: query.slice(0, 8000),
    documents,
    ...(topK ? { topN: topK } : {}),
    providerOptions: { gateway: gatewayOpts },
  });
  return ranking.map((r) => ({ index: r.originalIndex, relevanceScore: r.score }));
}
