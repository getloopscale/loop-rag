/**
 * Heuristic QueryClassifier (ROADMAP-v7 M0 walking skeleton) — keyword/shape signals,
 * zero I/O, deterministic. The LLM upgrade is M2; this proves the router wiring first.
 *
 * Decision order (first match wins):
 *   1. global_sensemaking — aggregative/thematic phrasing ("overarching themes across…",
 *      "summarize", "main topics", "common threads") that spans the corpus, not one fact.
 *   2. multi_hop — relational/entity-linking phrasing ("how did X influence Y through Z",
 *      "relationship between", "connect … via") that hops across entities.
 *   3. local_fact — the default: a single-fact lookup ("when was ENIAC built").
 *
 * Order matters: an aggregative query ("what are the overarching themes") must win over a
 * stray relational token; a relational query ("how did … influence … through …") must win
 * over the local-fact default. Empty/whitespace → local_fact (safe default, never throws).
 */
import type { QueryClass, QueryClassifier } from './types.js';

/** Aggregative/thematic signals → global_sensemaking (corpus-level sensemaking). */
const GLOBAL_SIGNALS: readonly string[] = [
  'overarching',
  'themes',
  'theme across',
  'across the',
  'across all',
  'across these',
  'overall',
  'summarize',
  'summary of',
  'main topics',
  'main themes',
  'in general',
  'broadly',
  'common threads',
  'recurring',
  'patterns across',
  'trends',
  'high-level',
  'big picture',
  'what are the main',
  'what are the key',
  'across the documents',
  'across the corpus',
];

/** Relational/entity-linking signals → multi_hop (hop across entities). */
const MULTI_HOP_SIGNALS: readonly string[] = [
  'how did',
  'how does',
  'influence',
  'influenced',
  'relationship between',
  'related to',
  'connect',
  'connection between',
  ' through ',
  ' via ',
  'led to',
  'lead to',
  'impact of',
  'chain from',
  'path from',
  'link between',
];

function matchesAny(haystack: string, signals: readonly string[]): boolean {
  return signals.some((s) => haystack.includes(s));
}

/**
 * A concrete, synchronously-computed heuristic classifier. Returned as the async
 * `QueryClassifier` port (its `classify` resolves immediately) so it is a drop-in for
 * the M2 LLM impl behind the same interface (LSP).
 */
export function createHeuristicQueryClassifier(): QueryClassifier {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await -- the port is async (M2 LLM impl); the heuristic resolves synchronously.
    async classify(query: string): Promise<QueryClass> {
      if (typeof query !== 'string' || query.trim() === '') return 'local_fact';
      const q = query.toLowerCase();
      if (matchesAny(q, GLOBAL_SIGNALS)) return 'global_sensemaking';
      if (matchesAny(q, MULTI_HOP_SIGNALS)) return 'multi_hop';
      return 'local_fact';
    },
  };
}
