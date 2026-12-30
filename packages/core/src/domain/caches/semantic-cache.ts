/**
 * Opt-in semantic cache (M9 T5.1) — reuse a cached answer when a new query's
 * embedding is cosine-similar (≥ threshold) to a previously-cached query in the
 * same `(workspace, collection, epoch)` namespace.
 *
 * **OFF by default (ADR D3).** Similarity ≠ identity, so an always-on semantic
 * cache could serve a subtly-wrong answer. It ships behind
 * `LOOPRAG_SEMANTIC_CACHE=on` and may only be enabled after the M2 eval gate
 * proves no faithfulness regression (`semantic-faithfulness-gate.test.ts`).
 *
 * No peer ships a semantic answer-cache (blueprint Corner 4 — honest negative
 * finding), so the design is looprag-original. Implemented over the existing
 * `Cache` port (no port extension): a bounded per-namespace index list of
 * `{vec, answer}` entries stored under a reserved key. EC-6: the namespace
 * INCLUDES the collection epoch, so an epoch bump makes prior semantic entries
 * unreachable — same invalidation guarantee as the exact cache.
 */
import type { Cache } from './types.js';

/** A cached (query-embedding → answer) pair for similarity lookup. */
export interface SemanticEntry<T = unknown> {
  readonly vec: number[];
  readonly answer: T;
}

/** Reserved index key holding the bounded entry list for a namespace. */
const INDEX_KEY = '__sem_index__';
/** Default max entries kept per namespace (bounded memory). */
const DEFAULT_MAX_ENTRIES = 50;

/** Epoch-scoped semantic namespace (EC-6 — epoch in the namespace). */
export function semanticNamespace(workspaceId: string, collectionId: string, epoch: number | string): string {
  return `${workspaceId}:sem:${collectionId}:${epoch}`;
}

/** Cosine similarity of two equal-length vectors. Returns 0 for a zero vector. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i] as number;
    const bi = b[i] as number;
    dot += ai * bi;
    na += ai * ai;
    nb += bi * bi;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * Find a cached answer whose query-embedding is cosine ≥ `threshold` to
 * `queryVec` within `ns`. Returns `undefined` on miss (or any cache error —
 * fail-open). The best match above threshold wins.
 */
export async function semanticLookup<T>(
  cache: Cache,
  ns: string,
  queryVec: number[],
  threshold: number,
): Promise<T | undefined> {
  const entries = (await cache.get<SemanticEntry<T>[]>(ns, INDEX_KEY).catch(() => undefined)) ?? [];
  let best: { sim: number; answer: T } | undefined;
  for (const e of entries) {
    const sim = cosineSimilarity(queryVec, e.vec);
    if (sim >= threshold && (best === undefined || sim > best.sim)) {
      best = { sim, answer: e.answer };
    }
  }
  return best?.answer;
}

/**
 * Append a `{vec, answer}` entry to the namespace's bounded index (fail-open).
 * Oldest entries are dropped once `maxEntries` is exceeded.
 */
export async function semanticStore<T>(
  cache: Cache,
  ns: string,
  queryVec: number[],
  answer: T,
  ttlMs?: number,
  maxEntries: number = DEFAULT_MAX_ENTRIES,
): Promise<void> {
  const existing =
    (await cache.get<SemanticEntry<T>[]>(ns, INDEX_KEY).catch(() => undefined)) ?? [];
  const next = [...existing, { vec: queryVec, answer }];
  const bounded = next.length > maxEntries ? next.slice(next.length - maxEntries) : next;
  await cache.set(ns, INDEX_KEY, bounded, ttlMs).catch(() => undefined);
}
