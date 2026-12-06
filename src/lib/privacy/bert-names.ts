import fs from "node:fs";
import path from "node:path";
import { alignPersonSpans, chunkForBert, type BertToken } from "./bert-align";
import type { NameSpan } from "./names";

/**
 * In-process person-name detector: distilbert-NER (int8 ONNX) through
 * transformers.js. It replaces the spaCy service on Railway as the second
 * candidate source next to compromise (see ./names.ts): in the pii-eval
 * harness (scripts/pii-eval/) it matched spaCy's recall with about 40% fewer
 * false positives, and it runs where the text already is — nothing leaves the
 * function.
 *
 * The model is not in git. `npm run build` downloads it into
 * models/distilbert-NER/ (scripts/fetch-ner-model.mjs, pinned and hash-checked)
 * and next.config.ts traces it, with the ONNX runtime's native binary, into
 * every API function.
 *
 * FAILS OPEN TO compromise, NOT TO UNREDACTED TEXT — the same rule as the
 * spaCy client. No model on disk, a load error, a first request that cannot
 * wait for the model, or a document that runs past its time budget all return
 * whatever was found so far (often []) and redaction proceeds on compromise and
 * the name dictionary. Failing closed would turn a cold start into a blocked
 * upload.
 */

const MODEL_ROOT = path.join(process.cwd(), "models");
const MODEL_NAME = "distilbert-NER";

/**
 * The same budget shape as the spaCy client: the upload dialog waits on short
 * text, background workflows redact whole documents. In-process, the budget is
 * checked between chunks, so a long document returns the names found so far
 * rather than nothing.
 */
const BUDGET_BASE_MS = 2_500;
const BUDGET_PER_1K_CHARS_MS = 200;
const BUDGET_MAX_MS = 20_000;

function budgetFor(text: string): number {
  const scaled = BUDGET_BASE_MS + (text.length / 1000) * BUDGET_PER_1K_CHARS_MS;
  return Math.min(BUDGET_MAX_MS, Math.round(scaled));
}

type Classifier = (text: string, options: { ignore_labels: string[] }) => Promise<BertToken[]>;

let loading: Promise<Classifier | null> | null = null;
/** True once the load has resolved without a model — logged then, not per text. */
let unavailable = false;

function disabled(): boolean {
  // Set by vitest.config.mts, so tests redact the same way with or without a
  // downloaded model on the machine running them.
  return process.env.PII_BERT_DISABLED === "true";
}

/** Starts the load once per instance. Resolves null (logged once) when it cannot. */
function loadClassifier(): Promise<Classifier | null> {
  loading ??= (async () => {
    if (!fs.existsSync(path.join(MODEL_ROOT, MODEL_NAME, "onnx", "model_int8.onnx"))) {
      console.error(
        "[privacy/bert-names] model not found in models/distilbert-NER (run scripts/fetch-ner-model.mjs); using compromise only"
      );
      unavailable = true;
      return null;
    }
    try {
      const started = Date.now();
      const { env, pipeline } = await import("@huggingface/transformers");
      env.localModelPath = MODEL_ROOT;
      env.allowRemoteModels = false;
      const classifier = (await pipeline("token-classification", MODEL_NAME, {
        dtype: "int8",
      })) as unknown as Classifier;
      console.log(`[privacy/bert-names] model loaded in ${Date.now() - started}ms`);
      return classifier;
    } catch (err) {
      console.error(
        `[privacy/bert-names] model failed to load (${err instanceof Error ? err.name : "unknown"}); using compromise only`
      );
      unavailable = true;
      return null;
    }
  })();
  return loading;
}

const timeout = (ms: number) => new Promise<null>((resolve) => setTimeout(() => resolve(null), ms).unref());

/** Start loading the model without waiting for it. A no-op once started, or when switched off. */
export function preloadBertModel(): void {
  if (!disabled()) void loadClassifier();
}

/**
 * The upload warm-up's wait (see GET /api/drive/ingest). A request's own wait is
 * capped by its time budget, so a warm-up that went through redactPii could
 * answer before a slow cold load finished and leave the instance to be frozen
 * mid-load. This waits for the whole load, up to a ceiling so a stuck load
 * cannot hold the request open.
 */
const WARM_MAX_WAIT_MS = 10_000;

export async function warmBertModel(): Promise<boolean> {
  if (disabled()) return false;
  return (await Promise.race([loadClassifier(), timeout(WARM_MAX_WAIT_MS)])) !== null;
}

export async function fetchBertPeople(text: string): Promise<NameSpan[]> {
  if (disabled() || !text.trim()) return [];
  const deadline = Date.now() + budgetFor(text);

  // A cold instance may still be loading the model. Wait out the budget, not
  // longer; the load carries on and the next request gets it.
  const classify = await Promise.race([loadClassifier(), timeout(deadline - Date.now())]);
  if (!classify) {
    if (!unavailable) console.warn("[privacy/bert-names] model still loading; using compromise only for this text");
    return [];
  }

  const spans: NameSpan[] = [];
  try {
    for (const part of chunkForBert(text)) {
      if (Date.now() > deadline) {
        // Log the sizes, never the text.
        console.warn(
          `[privacy/bert-names] budget spent at ${part.offset}/${text.length} chars; the rest uses compromise only`
        );
        break;
      }
      if (!part.text.trim()) continue;
      const tokens = await classify(part.text, { ignore_labels: [] });
      for (const s of alignPersonSpans(part.text, tokens)) {
        spans.push({ start: s.start + part.offset, end: s.end + part.offset });
      }
    }
  } catch (err) {
    console.error(`[privacy/bert-names] inference failed (${err instanceof Error ? err.name : "unknown"})`);
  }
  return spans;
}
