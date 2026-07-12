/**
 * ROADMAP-v6 — the `LlmGraphExtractor`: a `GraphExtractor` adapter that turns the
 * pure MS-GraphRAG extraction module (prompt + parser) into a drop-in async
 * extractor behind the existing port (M0 ADR-M0-1). Temperature 0 for
 * reproducibility (M0 ADR-M0-4). M2 added bounded multi-round GLEANING
 * (`maxGleanings`, default 1; 0 = M0 single-pass), cumulative token metering via
 * `onUsage` (M1), and relationship descriptions on edges. Best-effort: an LLM/parse
 * failure degrades to the rounds already accumulated (never a throw — extraction is
 * a derived index, per the `extract-stage.ts` best-effort contract).
 */
import type { LlmProvider } from '../llm-providers/index.js';
import type { Message } from '../llm-providers/types.js';

import type { Extraction, ExtractedEntity, ExtractedEdge, GraphExtractor } from './graph-extractor.js';
import { normalizeEntityName } from './graph-extractor.js';
import {
  CONTINUE_PROMPT,
  DEFAULT_ENTITY_TYPES,
  LOOP_PROMPT,
  RECORD_DELIMITER,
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
   * owning I/O. Also gives ops visibility into per-chunk LLM usage. Called ONCE per
   * `extract` with the CUMULATIVE tokens across all gleaning rounds (ROADMAP-v6 M2). */
  readonly onUsage?: (usage: { totalTokens: number }) => void;
  /** ROADMAP-v6 M2: number of gleaning rounds (default 1 = one initial extraction +
   * up to one "continue" round). 0 = single-pass (M0 behavior). Bounds cost. */
  readonly maxGleanings?: number;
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
  const maxGleanings = Math.max(0, Math.trunc(opts.maxGleanings ?? 1));
  const genOpts = { temperature: 0, ...(opts.model !== undefined ? { model: opts.model } : {}) };
  return {
    async extract(text: string): Promise<Extraction> {
      // ROADMAP-v6 M2 — bounded gleaning: extract, then re-prompt "what did you miss"
      // up to maxGleanings rounds (stopping early on a 'N' answer). Accumulate the
      // concatenated round outputs + the cumulative token cost; report usage ONCE.
      const messages: Message[] = renderExtractionPrompt(text, entityTypes);
      const parts: string[] = [];
      let totalTokens = 0;
      try {
        const first = await opts.llmProvider.generate(messages, genOpts);
        parts.push(first.text);
        totalTokens += first.usage?.totalTokens ?? 0;
        messages.push({ role: 'assistant', content: first.text });

        for (let round = 0; round < maxGleanings; round++) {
          messages.push({ role: 'user', content: CONTINUE_PROMPT });
          const glean = await opts.llmProvider.generate(messages, genOpts);
          parts.push(glean.text);
          totalTokens += glean.usage?.totalTokens ?? 0;
          messages.push({ role: 'assistant', content: glean.text });
          if (round >= maxGleanings - 1) break; // no LOOP check after the last round
          messages.push({ role: 'user', content: LOOP_PROMPT });
          const loop = await opts.llmProvider.generate(messages, genOpts);
          totalTokens += loop.usage?.totalTokens ?? 0;
          messages.push({ role: 'assistant', content: loop.text });
          // Fail-soft: anything not starting with 'Y' means "done" → stop (bounds cost).
          if (loop.text.trim().charAt(0).toUpperCase() !== 'Y') break;
        }
      } catch (err) {
        // Propagate cancellation; degrade best-effort on a provider/network failure.
        // Whatever rounds already completed are still parsed below (never a throw).
        if (err instanceof Error && err.name === 'AbortError') throw err;
      }
      opts.onUsage?.({ totalTokens });

      // Concatenate rounds with the record delimiter so the last record of one round
      // does not merge with the first of the next.
      const parsed = parseExtraction(parts.join(`\n${RECORD_DELIMITER}\n`));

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
      // Dedupe by unordered pair so gleaning rounds do not emit duplicate edges
      // (ROADMAP-v6 M2) — keep the first occurrence (with its description).
      const edgeByPair = new Map<string, ExtractedEdge>();
      for (const r of parsed.relationships) {
        const src = normalizeEntityName(r.src);
        const dst = normalizeEntityName(r.dst);
        if (src === '' || dst === '' || src === dst) continue;
        if (!entityByNorm.has(src) || !entityByNorm.has(dst)) continue; // orphan filter
        const [a, b] = src <= dst ? [src, dst] : [dst, src];
        const pairKey = `${a}\x00${b}`;
        const prior = edgeByPair.get(pairKey);
        if (prior !== undefined) {
          // Same pair seen again across gleaning rounds: upgrade an empty description
          // to a non-empty one (a later round may describe an edge the first only named).
          if ((prior.description ?? '') === '' && r.description !== '') {
            edgeByPair.set(pairKey, { ...prior, description: r.description });
          }
          continue;
        }
        edgeByPair.set(pairKey, {
          srcNormalizedName: src,
          dstNormalizedName: dst,
          weight: Math.max(1, Math.round(r.weight)),
          ...(r.description !== '' ? { description: r.description } : {}),
        });
      }

      return { entities: [...entityByNorm.values()], edges: [...edgeByPair.values()] };
    },
  };
}
