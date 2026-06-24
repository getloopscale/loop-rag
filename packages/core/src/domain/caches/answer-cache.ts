/**
 * Answer + retrieval cache key helpers (M9 T4.1).
 *
 * Pure functions that build a deterministic, tenant-scoped, epoch-aware cache
 * key for the exact answer cache + the retrieval cache. The key idiom is
 * `sha256(canonical-config)` (llama-index transformation hash,
 * `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/
 * core/ingestion/pipeline.py:69`), extended with the collection `cache_epoch`
 * + a workspace-prefixed namespace.
 *
 * EC-3: `stableStringify` recursively SORTS object keys before serialization,
 * so an equivalent `filter` (`{a,b}` vs `{b,a}`) hashes identically —
 * `JSON.stringify` does NOT canonicalize key order, which would silently
 * collapse the hit rate for any request carrying a filter.
 *
 * EC-5 (query normalization): trim + collapse internal whitespace ONLY — NO
 * lowercasing, so `API` and `api` stay distinct (case-sensitive corpora must
 * not collide two different questions onto one cached answer).
 */
import { createHash } from 'node:crypto';

/** Recursively key-sorted JSON serialization (canonical, order-independent). */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts = keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`);
  return `{${parts.join(',')}}`;
}

/** Conservative query normalization: trim + collapse whitespace, NO lowercase. */
export function normalizeQuery(q: string): string {
  return q.trim().replace(/\s+/g, ' ');
}

export interface AnswerCacheKeyInput {
  workspaceId: string;
  collectionId: string;
  epoch: number;
  query: string;
  top_k?: number | undefined;
  strategy?: string | undefined;
  rerank?: boolean | undefined;
  rerank_top_n?: number | undefined;
  recency_bias?: boolean | undefined;
  filter?: unknown;
  self_check?: boolean | undefined;
  corrective?: boolean | undefined;
}

export type RetrievalCacheKeyInput = Omit<AnswerCacheKeyInput, 'self_check' | 'corrective'>;

/** `{ns, key}` for the exact answer cache. */
export function answerCacheKey(input: AnswerCacheKeyInput): { ns: string; key: string } {
  const ns = `${input.workspaceId}:ans:${input.collectionId}`;
  const canonical = {
    epoch: input.epoch,
    q: normalizeQuery(input.query),
    top_k: input.top_k ?? null,
    strategy: input.strategy ?? null,
    rerank: input.rerank ?? null,
    rerank_top_n: input.rerank_top_n ?? null,
    recency_bias: input.recency_bias ?? null,
    filter: input.filter ?? null,
    self_check: input.self_check ?? null,
    corrective: input.corrective ?? null,
  };
  const key = createHash('sha256').update(stableStringify(canonical)).digest('hex');
  return { ns, key };
}

/** `{ns, key}` for the retrieval cache. */
export function retrievalCacheKey(input: RetrievalCacheKeyInput): { ns: string; key: string } {
  const ns = `${input.workspaceId}:ret:${input.collectionId}`;
  const canonical = {
    epoch: input.epoch,
    q: normalizeQuery(input.query),
    top_k: input.top_k ?? null,
    strategy: input.strategy ?? null,
    rerank: input.rerank ?? null,
    rerank_top_n: input.rerank_top_n ?? null,
    recency_bias: input.recency_bias ?? null,
    filter: input.filter ?? null,
  };
  const key = createHash('sha256').update(stableStringify(canonical)).digest('hex');
  return { ns, key };
}
