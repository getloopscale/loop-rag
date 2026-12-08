import { z } from 'zod';

/**
 * The message a client sees when it sends a removed strategy value.
 *
 * ROADMAP-v9 M2 (ADR 0009) — `'graph'` and `'global'` were removed. Before the
 * removal they reached `graphWithVectorFallback`, which silently re-issued the
 * query as `'vector'`, so the caller could not tell that the strategy it asked
 * for did nothing. A typed rejection that NAMES the removal and the replacement
 * makes that failure self-diagnosing (`.claude/rules/testing.md` § 4.1,
 * `.claude/rules/error-handling.md` § 2).
 *
 * Exported so the negative-case tests assert the exact string rather than a
 * fragment, and so the three HTTP handlers' 422 bodies are pinned to it.
 */
export const REMOVED_STRATEGY_MESSAGE =
  "strategy must be one of: vector, keyword, hybrid. 'graph' and 'global' were removed in v9-M2 (see CHANGELOG and ADR 0009); use 'hybrid'.";

/**
 * Retrieval strategy. The upstream API picks implicitly; LoopScaleRag exposes the choice
 * (PRD §RF-011).
 *
 * The `{ message }` create-param is the mechanism verified against the installed
 * zod (3.25.76): it DOES override the default `invalid_enum_value` message, while
 * `invalid_type_error` does NOT (an invalid enum value is not an invalid type).
 */
export const RetrievalStrategySchema = z.enum(['vector', 'keyword', 'hybrid'], {
  message: REMOVED_STRATEGY_MESSAGE,
});
export type RetrievalStrategy = z.infer<typeof RetrievalStrategySchema>;
