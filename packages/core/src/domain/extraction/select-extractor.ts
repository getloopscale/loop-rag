/**
 * ROADMAP-v7 M6 — per-collection auto-extractor selection (cost-quality).
 *
 * A pure Strategy selector over the two EXISTING extractors (`createLlmGraphExtractor` +
 * `createHeuristicExtractor`, both `GraphExtractor`): pick the LLM extractor when a per-collection richness
 * signal meets a threshold, else the cheaper heuristic. DIP — both extractors injected; no I/O here. The
 * signal itself (typed-entity density + level-0 community count after a sample ingest) is computed by the
 * caller and passed in as a number, so the selector stays pure + unit-testable without a pool.
 *
 * The M2/M3/M4 finding frames the honesty (ADR-M6-4): on a small corpus the LLM extractor's global-recall
 * payoff may be modest, so the signal-driven pick is measured, not assumed — a wrong prediction is reported.
 */
import type { GraphExtractor } from './graph-extractor.js';

/**
 * A per-collection richness signal, computed after a sample ingest. Higher ⇒ the graph forms more richly ⇒
 * the LLM extractor's quality is more likely to pay off. The `value` is the scalar the selector thresholds;
 * the components are carried for the evidence/audit (so a human can recalibrate the threshold).
 */
export interface CollectionRichnessSignal {
  /** The scalar the selector thresholds (e.g. typed-entity density, or a blend with the community count). */
  readonly value: number;
  /** Typed entities per chunk (`count(type<>'entity') / chunks`) — the primary richness component. */
  readonly typedEntityDensity: number;
  /** Number of coarsest-level (level-0) communities the sample ingest formed. */
  readonly levelZeroCommunityCount: number;
}

/** Inputs to `selectExtractor` — the measured signal, the threshold, and the two injected extractors. */
export interface SelectExtractorInput {
  /** The measured per-collection richness signal value (>= 0). */
  readonly signal: number;
  /** The pick threshold: `signal >= threshold` ⇒ LLM, else heuristic (inclusive at the boundary). */
  readonly threshold: number;
  /** The LLM extractor (richer graph, ≥1 metered LLM call/chunk). */
  readonly llm: GraphExtractor;
  /** The heuristic extractor (cheaper, ZERO LLM calls). */
  readonly heuristic: GraphExtractor;
}

/**
 * Pick the extractor for a collection from its richness signal. Pure + total: `signal >= threshold` returns
 * the injected LLM extractor, else the heuristic. No I/O, no side effects — same inputs return the
 * same-identity extractor.
 */
export function selectExtractor(input: SelectExtractorInput): GraphExtractor {
  return input.signal >= input.threshold ? input.llm : input.heuristic;
}
