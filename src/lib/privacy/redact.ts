import { AsyncLocalStorage } from "node:async_hooks";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getAiUsageContext } from "@/lib/ai-usage-context";
import { getPlatformSetting } from "@/lib/settings";
import { findPatternSpans, applyAllowList, type Span, type RedactionConfig } from "./patterns";
import { getNameDetector } from "./names";

export type PiiCounts = Record<string, number>;

/**
 * Per-type occurrence and distinct-value counts, for the disclosure log.
 * Counts only — the values themselves are never recorded anywhere, since that
 * would move the PII into a long-retention audit table.
 */
export type PiiDetail = Record<string, { total: number; distinct: number }>;

interface PiiContext {
  counts: PiiCounts;
  detail: PiiDetail;
}

const piiContext = new AsyncLocalStorage<PiiContext>();

/** Thrown when redaction cannot complete. Callers must NOT send the text. */
export class RedactionFailedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RedactionFailedError";
  }
}

/**
 * Run `fn` inside a tracking scope so that PII counts from any nested
 * redactPii() call are accumulated and returned alongside the result.
 * Outside this scope, redactPii() still works — counts are just discarded.
 */
export async function withPiiTracking<T>(
  fn: () => Promise<T>
): Promise<{ result: T; counts: PiiCounts; detail: PiiDetail }> {
  const ctx: PiiContext = { counts: {}, detail: {} };
  const result = await piiContext.run(ctx, fn);
  return { result, counts: ctx.counts, detail: ctx.detail };
}

/**
 * Board members, administrators, and staff — the names that must survive
 * redaction. Sourced from the tenant's own users table, which already holds
 * exactly this population.
 *
 * Note what this is NOT: a student roster. BoardDrive has no student records,
 * and introducing one to improve redaction would create a standing database of
 * student names inside the product — a materially worse privacy posture than
 * the problem it solves. Board and staff names are public record and already
 * stored, so using them costs nothing.
 */
/**
 * The roster per district, held for a minute and shared by concurrent
 * readers. Every redactPii call needs it, and a board tool redacts each item
 * separately — a 30-item agenda was 30 identical user-table reads into a
 * three-connection pool. Keyed on the district's database handle (one per
 * district while its pool is cached). Staleness is safe in both directions
 * that matter: a member added in the last minute is redacted (over-redaction),
 * and a member just removed still has a public-record name.
 */
const ROSTER_TTL_MS = 60_000;
const rosterCache = new WeakMap<object, { expiresAt: number; names: Promise<string[]> }>();

function cachedRoster(db: Awaited<ReturnType<typeof getTenantDb>>): Promise<string[]> {
  const hit = rosterCache.get(db);
  if (hit && hit.expiresAt > Date.now()) return hit.names;
  const names = db.query.users
    .findMany({ columns: { name: true } })
    .then((rows) => rows.map((r) => r.name).filter((n): n is string => !!n));
  rosterCache.set(db, { expiresAt: Date.now() + ROSTER_TTL_MS, names });
  // A failed read is not kept: the next call tries again.
  names.catch(() => rosterCache.delete(db));
  return names;
}

async function loadRosterAllowList(tenantId?: string | null): Promise<string[]> {
  try {
    // Tenant, in order: an explicit id from a caller with no request context
    // (the inbound-email webhook); the AI-usage context a durable workflow
    // step sets for attribution (runWithAiUsageContext wraps the AI call this
    // redaction precedes); else the request headers. Without one the handle
    // throws, the allowlist comes back empty, and every board and staff name
    // gets redacted — still safe, but "add Dr. Smith's contract to consent"
    // reaches the model as "[PERSON_1]'s contract". A caller outside all three
    // still falls through to the catch below, as before.
    const db = await getTenantDb(tenantId ?? getAiUsageContext()?.tenantId ?? undefined);
    return await cachedRoster(db);
  } catch (err) {
    // No tenant context at all, or an unreachable DB. The
    // allowlist only ever *prevents* redaction, so proceeding without it
    // over-redacts rather than under-redacts — safe to continue.
    console.warn("[redact] roster allowlist unavailable, continuing without it:", err);
    return [];
  }
}

async function loadConfig(): Promise<RedactionConfig> {
  const parseList = (raw: string | null): string[] =>
    (raw ?? "")
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);

  const [denyRaw, allowRaw] = await Promise.all([
    getPlatformSetting("redactionDenyList"),
    getPlatformSetting("redactionAllowList"),
  ]);

  return { denyList: parseList(denyRaw), allowList: parseList(allowRaw) };
}

/** Merge overlapping spans, keeping the widest. */
function mergeSpans(spans: Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start < last.end) {
      if (s.end > last.end) last.end = s.end;
      continue;
    }
    out.push({ ...s });
  }
  return out;
}

function mergeCounts(counts: PiiCounts, distinct: Record<string, number>): void {
  const ctx = piiContext.getStore();
  if (!ctx) return;
  for (const [type, n] of Object.entries(counts)) {
    ctx.counts[type] = (ctx.counts[type] ?? 0) + n;
    const prev = ctx.detail[type] ?? { total: 0, distinct: 0 };
    ctx.detail[type] = {
      total: prev.total + n,
      distinct: prev.distinct + (distinct[type] ?? 0),
    };
  }
}

/**
 * Replace detected PII with stable per-document pseudonyms.
 *
 * Stable rather than flat: a flat `[PERSON]` for every name produces
 * "[PERSON] reported that [PERSON] had contacted [PERSON]", which is useless
 * to summarize. Numbering preserves coreference so the model can still track
 * who did what, at no cost to the redaction itself.
 */
function applySpans(
  text: string,
  spans: Span[]
): { redacted: string; counts: PiiCounts; distinct: Record<string, number> } {
  const counts: PiiCounts = {};
  const labels = new Map<string, string>();
  const perType = new Map<string, number>();

  let out = "";
  let cursor = 0;

  for (const span of spans) {
    const value = text.slice(span.start, span.end);
    const key = `${span.type}:${value.toLowerCase()}`;
    let label = labels.get(key);
    if (!label) {
      const n = (perType.get(span.type) ?? 0) + 1;
      perType.set(span.type, n);
      label = `[${span.type}_${n}]`;
      labels.set(key, label);
    }
    counts[span.type] = (counts[span.type] ?? 0) + 1;
    out += text.slice(cursor, span.start) + label;
    cursor = span.end;
  }
  out += text.slice(cursor);

  // perType counted one label per distinct value, so it IS the distinct count.
  const distinct: Record<string, number> = {};
  for (const [type, n] of perType) distinct[type] = n;

  return { redacted: out, counts, distinct };
}

/**
 * The redaction itself, with its inputs handed in rather than read from the
 * district and platform settings. `redactPii` is this plus those reads, the
 * tracking scope and failing closed. Exported for evaluation scripts, which
 * have no district to read a roster from and must still redact exactly as
 * production does. Throws on failure; it is the caller's job to fail closed.
 */
export async function redactWith(
  text: string,
  roster: Promise<string[]> | string[],
  config: Promise<RedactionConfig> | RedactionConfig
): Promise<{ redacted: string; counts: PiiCounts; distinct: Record<string, number> }> {
  // Awaited together so a failure in either rejects this call rather than
  // leaving the other unobserved.
  const [cfg, nameSpans] = await Promise.all([
    Promise.resolve(config),
    getNameDetector().detect(text, Promise.resolve(roster)),
  ]);
  const patternSpans = findPatternSpans(text, cfg);
  const all = applyAllowList(
    text,
    [...patternSpans, ...nameSpans.map((s) => ({ ...s, type: "PERSON" }))],
    cfg
  );
  return applySpans(text, mergeSpans(all));
}

/**
 * Remove personal information from `text` before it is sent to an AI vendor.
 *
 * FAILS CLOSED. On any error this throws RedactionFailedError rather than
 * returning the original text. The previous DLP-backed implementation returned
 * unredacted text on eight separate paths (disabled, unconfigured, missing
 * token, non-200, malformed response, timeout, and two error branches), which
 * meant a transient outage silently sent raw student data to the model. Because
 * this pass is in-process there is no network dependency to soft-fail on, which
 * is what makes failing closed practical.
 */
export async function redactPii(text: string, tenantId?: string | null): Promise<string> {
  if (!text) return text;

  try {
    // The name pass starts now, handed the roster as a promise, so its remote
    // call (see ./remote-names.ts) is in flight while the settings and roster
    // reads are.
    const { redacted, counts, distinct } = await redactWith(
      text,
      loadRosterAllowList(tenantId),
      loadConfig()
    );
    mergeCounts(counts, distinct);

    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    console.log(
      `[redact] scanned ${text.length} chars, redacted ${total} ${total === 1 ? "entity" : "entities"}`
    );

    return redacted;
  } catch (err) {
    console.error("[redact] redaction failed — refusing to send unredacted text:", err);
    throw new RedactionFailedError("PII redaction failed; content was not sent to the AI provider", {
      cause: err,
    });
  }
}
