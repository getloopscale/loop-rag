/**
 * LLM-backed QueryClassifier (ROADMAP-v7 M2). One metered LLM call classifies a query into a `QueryClass`.
 * Justified over the heuristic (M0) because multi_hop is SEMANTIC — the M1 discover proved the heuristic
 * cannot discriminate it without overfitting (parsimony rung 6, ADR-M2-1).
 *
 * Bounded exactly like the v6 extractor (ADR-M2-5):
 *   - one `LlmProvider.generate` call per query (temp 0 for determinism);
 *   - optional sha-cache (via the `Cache` port) — a repeat query makes ZERO new LLM calls;
 *   - a fail-closed cumulative token ceiling — once spent, it degrades to the heuristic;
 *   - the HEURISTIC classifier is the fallback on ANY failure (bad reply / LLM error / ceiling / empty).
 * Metering via an optional `onUsage` callback (no I/O owned by the pure module).
 */
import { createHash } from 'node:crypto';

import type { Cache } from '../caches/index.js';
import type { LlmProvider, Message } from '../llm-providers/index.js';

import { createHeuristicQueryClassifier } from './heuristic-query-classifier.js';
import type { QueryClass, QueryClassifier } from './types.js';

const CLASSES: readonly QueryClass[] = ['local_fact', 'global_sensemaking', 'multi_hop'];
const CACHE_NS = 'query-class';

/** The classification prompt. Deterministic (temp 0). Describes the 3 classes + a strict output directive. */
export const CLASSIFY_SYSTEM_PROMPT =
  'You classify a search query into exactly ONE retrieval-intent class:\n' +
  '- local_fact: a single specific fact lookup (who/what/when/where about one entity).\n' +
  '- global_sensemaking: an aggregative/thematic question spanning the whole corpus (themes, patterns, summaries).\n' +
  '- multi_hop: an answer that requires LINKING two or more facts/entities (e.g. "who did X that later did Y", ' +
  '"the thing that succeeded Z"), even when no explicit relational word appears.\n' +
  'Respond with ONLY one of these three words: local_fact, global_sensemaking, multi_hop.';

export interface LlmQueryClassifierOptions {
  /** Optional sha-cache: a repeat query returns the cached class with zero new LLM calls. */
  readonly cache?: Cache;
  /** Fail-closed cumulative token ceiling. Once cumulative tokens ≥ cap, classify degrades to the heuristic. */
  readonly tokenCap?: number;
  /** Model override (else the provider default). */
  readonly model?: string;
  /** The fallback classifier (defaults to the heuristic) — used on any LLM/parse/ceiling failure. */
  readonly fallback?: QueryClassifier;
  /** Metering hook — cumulative tokens after each real LLM call. */
  readonly onUsage?: (usage: { totalTokens: number }) => void;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Parse the class from an LLM reply — the first of the 3 class words that appears (case-insensitive). */
function parseClass(text: string): QueryClass | null {
  const t = text.toLowerCase();
  let best: { cls: QueryClass; at: number } | null = null;
  for (const c of CLASSES) {
    const at = t.indexOf(c);
    if (at !== -1 && (best === null || at < best.at)) best = { cls: c, at };
  }
  return best?.cls ?? null;
}

export function createLlmQueryClassifier(
  llmProvider: LlmProvider,
  opts: LlmQueryClassifierOptions = {},
): QueryClassifier {
  const fallback = opts.fallback ?? createHeuristicQueryClassifier();
  let cumulativeTokens = 0;

  return {
    async classify(query: string): Promise<QueryClass> {
      if (typeof query !== 'string' || query.trim() === '') return 'local_fact';

      const key = sha256(query);
      // 1. Cache hit → zero LLM (fail-open: a cache error just falls through to the LLM path).
      if (opts.cache !== undefined) {
        const cached = await opts.cache.get<QueryClass>(CACHE_NS, key);
        if (cached !== undefined && CLASSES.includes(cached)) return cached;
      }
      // 2. Fail-closed ceiling → the heuristic (no unbounded cost).
      if (opts.tokenCap !== undefined && cumulativeTokens >= opts.tokenCap) {
        return fallback.classify(query);
      }
      // 3. One metered LLM call; ANY failure degrades to the heuristic (fail-soft).
      try {
        const messages: Message[] = [
          { role: 'system', content: CLASSIFY_SYSTEM_PROMPT },
          { role: 'user', content: query },
        ];
        const res = await llmProvider.generate(messages, {
          temperature: 0,
          ...(opts.model !== undefined ? { model: opts.model } : {}),
        });
        cumulativeTokens += res.usage?.totalTokens ?? 0;
        opts.onUsage?.({ totalTokens: cumulativeTokens });
        const cls = parseClass(res.text);
        if (cls === null) return fallback.classify(query);
        if (opts.cache !== undefined) await opts.cache.set<QueryClass>(CACHE_NS, key, cls);
        return cls;
      } catch {
        return fallback.classify(query);
      }
    },
  };
}
