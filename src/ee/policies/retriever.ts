/**
 * Hybrid retrieval over a tenant's policy_chunks.
 *
 * Drizzle's query builder has no cosine operator, so these use raw SQL via
 * db.execute(sql`...`). The query embedding is passed as a pgvector literal
 * ("[a,b,...]") and cast with ::vector.
 *
 * Pipeline:
 *   1. Hybrid candidate generation — vector (cosine) + lexical
 *      (websearch_to_tsquery over the generated chunk_tsv column) fused with
 *      Reciprocal Rank Fusion, balanced per document. The lexical leg is what
 *      catches exact terms a board member actually types — "2:20", "FOIA",
 *      "Title IX" — that dense retrieval alone tends to blur.
 *   2. Cross-encoder rerank (Voyage rerank-2.5) over the over-fetched
 *      candidates. Falls back to RRF order if reranking fails, so a Voyage
 *      outage degrades quality instead of breaking search.
 *   3. Neighbour expansion — pull adjacent chunks of the same policy and merge
 *      contiguous runs, so the model sees whole provisions rather than
 *      400-token fragments.
 */
import { sql } from "drizzle-orm";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { embedQuery, rerank } from "./embedder";

export interface RetrievedChunk {
  id: string;
  document_id: string;
  policy_number: string | null;
  policy_title: string | null;
  page_number: number;
  chunk_index: number;
  chunk_text: string;
  document_title: string;
  file_name: string;
  distance: number;
  /** Cross-encoder relevance from the rerank stage (higher = more relevant). */
  rerank_score?: number;
}

/** A contiguous run of chunks from one policy, merged back into one passage. */
export interface PolicyExcerpt {
  document_id: string;
  document_title: string;
  policy_number: string | null;
  policy_title: string | null;
  /** Page the excerpt starts on — what a citation links to. */
  page_number: number;
  text: string;
  /** Best rerank score among the chunks that formed this excerpt. */
  score: number;
}

const vec = (e: number[]) => `[${e.join(",")}]`;

// Both drivers (pg and @neondatabase/serverless) return { rows } from execute().
async function run<T>(db: TenantDatabase, query: ReturnType<typeof sql>): Promise<T[]> {
  const res = (await db.execute(query)) as unknown as { rows: T[] };
  return res.rows ?? (res as unknown as T[]);
}

/**
 * Rerank candidates with a cross-encoder and keep the top `limit`. Candidates
 * must arrive in a sensible order already — that ordering is the fallback if
 * the rerank call fails.
 */
async function rerankSelect(
  question: string,
  candidates: RetrievedChunk[],
  limit: number
): Promise<RetrievedChunk[]> {
  if (candidates.length === 0) return candidates;

  let ordered: RetrievedChunk[];
  try {
    const docs = candidates.map((c) => {
      const heading = [c.policy_number, c.policy_title].filter(Boolean).join(" ");
      return heading ? `${heading}\n${c.chunk_text}` : c.chunk_text;
    });
    const results = await rerank(question, docs);
    // Index comes back from Voyage; anything outside the array we sent would
    // spread `undefined` into a chunk-shaped hole and surface as a citation
    // with no document. Drop those instead.
    ordered = results
      .filter((r) => Number.isInteger(r.index) && r.index >= 0 && r.index < candidates.length)
      .map((r) => ({
        ...candidates[r.index],
        rerank_score: r.relevanceScore,
      }));
    if (ordered.length === 0) ordered = candidates;
  } catch (err) {
    console.error("[policies/retriever] rerank failed, falling back to fused order:", err);
    ordered = candidates;
  }

  return ordered.slice(0, limit);
}

/**
 * Top `limit` policy chunks for a question, optionally restricted to specific
 * documents. `perDocument` caps how many candidates any one manual contributes
 * before reranking, so a single large file can't crowd out the others.
 */
export async function retrievePolicyChunks(
  db: TenantDatabase,
  question: string,
  opts: { documentIds?: string[]; limit?: number } = {}
): Promise<RetrievedChunk[]> {
  const limit = opts.limit ?? 12;
  const perDocument = Math.max(limit * 2, 24);
  const e = vec(await embedQuery(question));
  const documentIds = opts.documentIds ?? [];

  const documentFilter = () =>
    documentIds.length
      ? sql`AND pc.document_id IN (${sql.join(
          documentIds.map((id) => sql`${id}::uuid`),
          sql`, `
        )})`
      : sql``;

  const candidates = await run<RetrievedChunk>(
    db,
    sql`
      WITH vec AS (
        SELECT pc.id,
               ROW_NUMBER() OVER (
                 PARTITION BY pc.document_id
                 ORDER BY pc.embedding <=> ${e}::vector
               ) AS r
        FROM policy_chunks pc
        WHERE pc.embedding IS NOT NULL ${documentFilter()}
      ),
      lex AS (
        SELECT pc.id,
               ROW_NUMBER() OVER (
                 PARTITION BY pc.document_id
                 ORDER BY ts_rank_cd(pc.chunk_tsv, websearch_to_tsquery('english', ${question})) DESC
               ) AS r
        FROM policy_chunks pc
        WHERE pc.chunk_tsv @@ websearch_to_tsquery('english', ${question}) ${documentFilter()}
      ),
      fused AS (
        SELECT COALESCE(v.id, l.id) AS id,
               COALESCE(1.0 / (60 + v.r), 0) + COALESCE(1.0 / (60 + l.r), 0) AS rrf
        FROM (SELECT * FROM vec WHERE r <= ${perDocument}) v
        FULL OUTER JOIN (SELECT * FROM lex WHERE r <= ${perDocument}) l ON v.id = l.id
      ),
      candidates AS (
        SELECT pc.id, pc.document_id, pc.policy_number, pc.policy_title,
               pc.page_number, pc.chunk_index, pc.chunk_text,
               pd.title AS document_title, pd.file_name,
               COALESCE(pc.embedding <=> ${e}::vector, 1) AS distance,
               f.rrf,
               ROW_NUMBER() OVER (
                 PARTITION BY pc.document_id
                 ORDER BY f.rrf DESC, pc.embedding <=> ${e}::vector
               ) AS rn
        FROM fused f
        JOIN policy_chunks pc ON pc.id = f.id
        JOIN policy_documents pd ON pd.id = pc.document_id
        WHERE pd.status = 'READY'
      )
      SELECT id, document_id, policy_number, policy_title, page_number,
             chunk_index, chunk_text, document_title, file_name, distance
      FROM candidates
      WHERE rn <= ${perDocument}
      ORDER BY rrf DESC
    `
  );

  return rerankSelect(question, candidates, limit);
}

/**
 * Expand each retrieved chunk with its immediate neighbours in the same policy
 * and merge overlapping runs, so a provision that straddles a chunk boundary
 * reaches the model whole. Returns excerpts ordered best-first.
 */
export async function expandToExcerpts(
  db: TenantDatabase,
  chunks: RetrievedChunk[],
  neighbours = 1
): Promise<PolicyExcerpt[]> {
  if (chunks.length === 0) return [];

  // One round trip: fetch every chunk within `neighbours` of a hit, per document.
  const ranges = chunks.map(
    (c) =>
      sql`(pc.document_id = ${c.document_id}::uuid AND pc.chunk_index BETWEEN ${
        c.chunk_index - neighbours
      } AND ${c.chunk_index + neighbours})`
  );

  const rows = await run<{
    document_id: string;
    document_title: string;
    policy_number: string | null;
    policy_title: string | null;
    page_number: number;
    chunk_index: number;
    chunk_text: string;
  }>(
    db,
    sql`
      SELECT pc.document_id, pd.title AS document_title, pc.policy_number,
             pc.policy_title, pc.page_number, pc.chunk_index, pc.chunk_text
      FROM policy_chunks pc
      JOIN policy_documents pd ON pd.id = pc.document_id
      WHERE ${sql.join(ranges, sql` OR `)}
      ORDER BY pc.document_id, pc.chunk_index
    `
  );

  // Best score per (document, chunk_index) so merged runs inherit the hit's rank.
  const scoreFor = new Map<string, number>();
  for (const c of chunks) {
    const key = `${c.document_id}:${c.chunk_index}`;
    const score = c.rerank_score ?? 1 - c.distance;
    scoreFor.set(key, Math.max(scoreFor.get(key) ?? -Infinity, score));
  }

  // Merge contiguous chunk_index runs within a document into single excerpts.
  const excerpts: PolicyExcerpt[] = [];
  let current: (PolicyExcerpt & { lastIndex: number }) | null = null;

  for (const row of rows) {
    // chunk_index runs across the whole document, so the chunk after the last
    // one of policy 2:20 is the first of 2:250. Merging those would produce an
    // excerpt labelled 2:20 that quotes 2:250 — so a run must stay inside one
    // policy, not just one document.
    const contiguous =
      current !== null &&
      current.document_id === row.document_id &&
      current.policy_number === row.policy_number &&
      current.policy_title === row.policy_title &&
      row.chunk_index === current.lastIndex + 1;

    if (!contiguous) {
      if (current) excerpts.push(stripRunState(current));
      current = {
        document_id: row.document_id,
        document_title: row.document_title,
        policy_number: row.policy_number,
        policy_title: row.policy_title,
        page_number: row.page_number,
        text: row.chunk_text,
        score: scoreFor.get(`${row.document_id}:${row.chunk_index}`) ?? -Infinity,
        lastIndex: row.chunk_index,
      };
      continue;
    }

    current!.text += `\n\n${row.chunk_text}`;
    current!.lastIndex = row.chunk_index;
    const s = scoreFor.get(`${row.document_id}:${row.chunk_index}`);
    if (s !== undefined && s > current!.score) {
      current!.score = s;
      // A later chunk scoring higher means the real hit is deeper in the run —
      // cite the page it actually sits on.
      current!.page_number = row.page_number;
    }
  }
  if (current) excerpts.push(stripRunState(current));

  return excerpts
    .filter((x) => x.score > -Infinity)
    .sort((a, b) => b.score - a.score);
}

function stripRunState(run: PolicyExcerpt & { lastIndex: number }): PolicyExcerpt {
  const { lastIndex: _lastIndex, ...excerpt } = run;
  void _lastIndex;
  return excerpt;
}
