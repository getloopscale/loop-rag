/**
 * QueryClassifier port for `@usetheo/rag/query-classifier` (ROADMAP-v7 M0).
 *
 * Labels a query with its retrieval-intent class so the router can auto-select a
 * strategy (`global_sensemaking` → `strategy:'global'`, else the default), always
 * fail-closing to vector. A DIP boundary mirroring the `Grader` port: the API layer
 * consumes it; a heuristic impl satisfies it (M0); an LLM impl upgrades it (M2);
 * tests inject a stub. The class union is aligned with the eval `EvalStratum` labels
 * so the M1 accuracy harness can score runtime classifications against the gold.
 */

/** The retrieval-intent class of a query (aligned with `EvalStratum`). */
export type QueryClass = 'local_fact' | 'global_sensemaking' | 'multi_hop';

/** Per-call classifier options. */
export interface ClassifyOptions {
  /** Optional AbortSignal — propagated to an underlying LLM call (M2). */
  signal?: AbortSignal;
}

export interface QueryClassifier {
  /**
   * Classify a query into its retrieval-intent class. Async so a future LLM impl
   * (M2) fits the same port (the heuristic resolves synchronously). Empty/whitespace
   * input resolves to `local_fact` (a safe default — never throws for empty input).
   */
  classify(query: string, opts?: ClassifyOptions): Promise<QueryClass>;
}

/** Raised when the classifier cannot produce a class (e.g. an LLM impl's ungradeable
 * reply). The router treats this fail-soft: it proceeds with the default strategy,
 * never a crashed request. */
export class QueryClassifierError extends Error {
  override readonly name = 'QueryClassifierError';
  override readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.cause = cause;
  }
}
