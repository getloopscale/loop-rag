/**
 * ROADMAP-v6 M0 (T2.1) — the `LlmGraphExtractor`: a `GraphExtractor` adapter
 * that turns the pure MS-GraphRAG extraction module (prompt + parser) into a
 * drop-in async extractor behind the existing port (ADR-M0-1). Single LLM call
 * per chunk (no gleaning — that is M2), temperature 0 for reproducibility
 * (ADR-M0-4). Best-effort: an LLM/parse failure degrades to an empty extraction
 * for that chunk (extraction is a derived index, never a data-loss path —
 * `extract-stage.ts` best-effort contract), never a throw.
 */
import type { LlmProvider } from '../llm-providers/index.js';

import type { Extraction, ExtractedEntity, ExtractedEdge, GraphExtractor } from './graph-extractor.js';
import { normalizeEntityName } from './graph-extractor.js';
import {
  DEFAULT_ENTITY_TYPES,
  parseExtraction,
  renderExtractionPrompt,
} from './llm-entity-extractor.js';

export interface LlmGraphExtractorOptions {
  readonly llmProvider: LlmProvider;
  /** Model override; when omitted the provider's default (e.g. gpt-4o-mini) is used. */
  readonly model?: string;
  /** Entity-type taxonomy to extract; defaults to GraphRAG's four types. */
  readonly entityTypes?: readonly string[];
  /** ROADMAP-v6 M1: invoked with the token usage after each LLM call, so a caller
   * (the extract-stage) can meter cost + enforce a ceiling without the pure adapter
   * owning I/O. Also gives ops visibility into per-chunk LLM usage. */
  readonly onUsage?: (usage: { totalTokens: number }) => void;
}

/**
 * Build an async `GraphExtractor` backed by an LLM. Maps parsed entities →
 * `ExtractedEntity` (name, `normalizeEntityName`, type, mentionCount 1) and
 * parsed relationships → `ExtractedEdge` (normalized endpoints, integer weight),
 * dropping edges whose endpoints were not themselves extracted (orphan filter,
 * MS-GraphRAG hallucination cleanup).
 */
export function createLlmGraphExtractor(opts: LlmGraphExtractorOptions): GraphExtractor {
  const entityTypes = opts.entityTypes ?? DEFAULT_ENTITY_TYPES;
  return {
    async extract(text: string): Promise<Extraction> {
      let content: string;
      try {
        const messages = renderExtractionPrompt(text, entityTypes);
        const res = await opts.llmProvider.generate(messages, {
          temperature: 0,
          ...(opts.model !== undefined ? { model: opts.model } : {}),
        });
        content = res.text;
        // Report token usage for metering/ceiling (best-effort — provider may omit it).
        opts.onUsage?.({ totalTokens: res.usage?.totalTokens ?? 0 });
      } catch (err) {
        // Propagate cancellation (the caller asked to stop); degrade only on a
        // provider/network failure. Best-effort per chunk: an LLM failure never
        // crashes ingest (extraction is a derived index, never a data-loss path).
        if (err instanceof Error && err.name === 'AbortError') throw err;
        return { entities: [], edges: [] };
      }

      const parsed = parseExtraction(content);

      // Entities keyed by normalized name (graph-node identity).
      const entityByNorm = new Map<string, ExtractedEntity>();
      for (const e of parsed.entities) {
        const normalizedName = normalizeEntityName(e.name);
        if (normalizedName === '') continue;
        if (!entityByNorm.has(normalizedName)) {
          entityByNorm.set(normalizedName, {
            name: e.name,
            normalizedName,
            mentionCount: 1,
            ...(e.type !== '' ? { type: e.type } : {}),
          });
        }
      }

      // Edges: normalize endpoints, drop self- and orphan-edges (endpoint not an
      // extracted entity), integer weight (the graph_edges.weight column is int).
      const edges: ExtractedEdge[] = [];
      for (const r of parsed.relationships) {
        const src = normalizeEntityName(r.src);
        const dst = normalizeEntityName(r.dst);
        if (src === '' || dst === '' || src === dst) continue;
        if (!entityByNorm.has(src) || !entityByNorm.has(dst)) continue; // orphan filter
        edges.push({
          srcNormalizedName: src,
          dstNormalizedName: dst,
          weight: Math.max(1, Math.round(r.weight)),
          ...(r.description !== '' ? { description: r.description } : {}),
        });
      }

      return { entities: [...entityByNorm.values()], edges };
    },
  };
}
