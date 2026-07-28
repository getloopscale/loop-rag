/**
 * `@usetheo/rag/resilience` — the domain-owned resilience substrate (v9-M3).
 *
 * Everything here is PURE and imports NOTHING outside this directory. That constraint
 * is load-bearing in two directions:
 *   - `packages/api` can depend on it without a cycle, and the concrete breaker
 *     implementation stays in the private `@usetheo/rag-api` (`architecture.md § 2` —
 *     the domain declares the contract, the adapter satisfies it);
 *   - the published `@usetheo/rag` manifest gains no runtime dependency, so
 *     `pnpm --filter @usetheo/rag test:deps` stays green.
 */
export {
  classifyExternalFailure,
  explainExternalFailure,
  type FailureClass,
  type FailureExplanation,
} from './classify-failure.js';
export {
  BreakerOpenError,
  PASS_THROUGH_BREAKER,
  UNKNOWN_WORKSPACE,
  type BreakerRegistry,
  type BreakerState,
  type CircuitBreaker,
} from './circuit-breaker.js';
export { withTimeout } from './with-timeout.js';
