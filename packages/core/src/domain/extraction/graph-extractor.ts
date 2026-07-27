/**
 * The dependency-free heuristic graph extractor.
 *
 * Extracts entities as maximal runs of capitalized tokens (proper-noun spans) and
 * edges as windowed within-chunk co-occurrence. NO per-chunk LLM call, NO new
 * dependency — pure, deterministic, fast. Precision is bounded by design.
 *
 * ROADMAP-v9 M2 (ADR 0009) — the retrieval substrate this was originally written for
 * is removed. This module is KEPT because its surviving consumer is live product: the
 * OKF wiki materialisation handler calls `createHeuristicExtractor().extract()`
 * (`packages/api/src/server/handlers/documents.ts:240`) and `buildOkfWikiPages` types
 * its only parameter as `Extraction` (`domain/wiki/okf-producer.ts:56`). Read this file
 * as "the wiki's entity extractor", not as an ingest-pipeline stage.
 */

/** One extracted entity (identity = normalizedName within its scope). */
export interface ExtractedEntity {
  readonly name: string;
  readonly normalizedName: string;
  readonly mentionCount: number;
  /** Entity type (e.g. 'person', 'organization'); the heuristic omits it → the
   * store defaults to 'entity'. The LLM extractor (ROADMAP-v6 M0) sets it. */
  readonly type?: string;
}

/** One extracted undirected co-occurrence edge (by normalized entity names). */
export interface ExtractedEdge {
  readonly srcNormalizedName: string;
  readonly dstNormalizedName: string;
  readonly weight: number;
  /** LLM relationship description (ROADMAP-v6 M2); the heuristic omits it. */
  readonly description?: string;
}

export interface Extraction {
  readonly entities: readonly ExtractedEntity[];
  readonly edges: readonly ExtractedEdge[];
}

export interface GraphExtractor {
  /** Extract entities + edges from a chunk. Sync (heuristic) OR async (LLM,
   * ROADMAP-v6 M0) — callers MUST `await` the result (a no-op on the sync path). */
  extract(text: string): Extraction | Promise<Extraction>;
}

/**
 * A `GraphExtractor` whose `extract` is concretely SYNCHRONOUS (the heuristic path). Assignable to the
 * async-widened `GraphExtractor` port (a sync return satisfies the `Extraction | Promise<Extraction>`
 * union — LSP-clean), but callers that hold this narrower type may destructure the result directly
 * without `await`. The ROADMAP-v6 M0 port-widening kept the LLM path async; this preserves the sync
 * ergonomics for the heuristic's own callers/tests. */
export interface SyncGraphExtractor extends GraphExtractor {
  extract(text: string): Extraction;
}

export interface HeuristicExtractorOptions {
  /** Largest number of distinct entities kept per chunk (largest-valid-input bound). */
  readonly maxEntitiesPerChunk?: number;
  /** Co-occurrence window: each entity links to the next N distinct entities in order. */
  readonly cooccurrenceWindow?: number;
}

// Common words that are capitalized only because they start a sentence — dropped so
// "The", "In", "A" are not mistaken for entities. Compared case-insensitively.
const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'of',
  'in',
  'on',
  'at',
  'to',
  'for',
  'from',
  'by',
  'with',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'it',
  'this',
  'that',
  'these',
  'those',
  'we',
  'you',
  'they',
  'he',
  'she',
  'i',
  'if',
  'then',
  'so',
  'not',
  'no',
  'yes',
  'our',
  'their',
  'his',
  'her',
  'its',
  'when',
  'while',
  'after',
  'before',
]);

// A capitalized token: starts with an uppercase letter, then letters/digits.
const CAP_TOKEN = /^\p{Lu}[\p{L}\p{N}]*$/u;
// Tokenizer: unicode words (keeps apostrophes out; punctuation splits spans).
const TOKEN = /[\p{L}\p{N}]+/gu;

/** Normalize an entity name/anchor: lowercase, collapse whitespace, trim. Exported so
 * the M20 graph retriever's query anchors match stored `normalized_name` identically. */
export function normalizeEntityName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function createHeuristicExtractor(options: HeuristicExtractorOptions = {}): SyncGraphExtractor {
  const maxEntities = options.maxEntitiesPerChunk ?? 64;
  const window = options.cooccurrenceWindow ?? 4;

  return {
    extract(text: string): Extraction {
      if (typeof text !== 'string' || text.trim() === '') return { entities: [], edges: [] };

      // 1) Walk tokens; accumulate maximal runs of capitalized tokens into spans.
      const spans: string[] = []; // in order of appearance
      let run: string[] = [];
      const flush = (): void => {
        if (run.length === 0) return;
        // Strip leading/trailing sentence-initial stopwords: "In Berlin" → "Berlin".
        let s = 0;
        let e = run.length;
        while (s < e && STOPWORDS.has(run[s]!.toLowerCase())) s++;
        while (e > s && STOPWORDS.has(run[e - 1]!.toLowerCase())) e--;
        const trimmed = run.slice(s, e);
        run = [];
        if (trimmed.length === 0) return;
        // Drop a single-token span that is too short.
        if (trimmed.length === 1 && trimmed[0]!.length < 3) return;
        spans.push(trimmed.join(' '));
      };
      let lastEnd = 0;
      for (const m of text.matchAll(TOKEN)) {
        const tok = m[0];
        const start = m.index ?? 0;
        // A separator containing any non-space char (punctuation, newline) ends the
        // current span — "In Berlin, Acme Corp" is two entities, not one.
        if (/[^ ]/.test(text.slice(lastEnd, start))) flush();
        lastEnd = start + tok.length;
        if (CAP_TOKEN.test(tok)) run.push(tok);
        else flush();
      }
      flush();

      // 2) Fold spans into entities (dedupe by normalized name, count mentions,
      //    keep first-appearance order, cap at maxEntities).
      const order: string[] = [];
      const entities = new Map<string, { name: string; normalizedName: string; mentionCount: number }>();
      for (const span of spans) {
        const norm = normalizeEntityName(span);
        if (norm === '') continue;
        const existing = entities.get(norm);
        if (existing) {
          existing.mentionCount += 1;
        } else {
          if (entities.size >= maxEntities) continue; // largest-valid-input cap
          entities.set(norm, { name: span, normalizedName: norm, mentionCount: 1 });
          order.push(norm);
        }
      }

      // 3) Windowed co-occurrence edges over distinct entities in appearance order.
      const edgeWeights = new Map<string, { src: string; dst: string; weight: number }>();
      for (let i = 0; i < order.length; i++) {
        for (let j = i + 1; j <= i + window && j < order.length; j++) {
          const a = order[i]!;
          const b = order[j]!;
          if (a === b) continue;
          const [src, dst] = a <= b ? [a, b] : [b, a];
          const key = `${src}\x00${dst}`;
          const prior = edgeWeights.get(key);
          if (prior) prior.weight += 1;
          else edgeWeights.set(key, { src, dst, weight: 1 });
        }
      }

      return {
        entities: [...entities.values()],
        edges: [...edgeWeights.values()].map((e) => ({
          srcNormalizedName: e.src,
          dstNormalizedName: e.dst,
          weight: e.weight,
        })),
      };
    },
  };
}
