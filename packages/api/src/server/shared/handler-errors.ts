/**
 * R4.1.5 /review pass-1 F-arch-1 + F-arch-2 absorption — shared error-handling
 * helpers extracted from rc.13 retrievals.ts + r4-api-answers answers.ts.
 *
 * Rule of 3 trigger: both handlers carry byte-identical copies of `jsonErr`
 * + `isInfraRetrieverError`. Future RAG handlers (R4.1.5.x streaming, agent
 * routes, etc.) would compound the duplication. Extract NOW to a single
 * source of truth before drift sets in.
 *
 * Public exports stay minimal:
 *   - `jsonErr`   — typed error-response helper with optional headers
 *   - `isInfraRetrieverError` — classifier for RetrieverError variants that
 *                                map to 503 vs 422 per ADR D3 (rc.13 + r4.1.5)
 */
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { RetrieverError } from 'looprag-core/retrievers';

export function jsonErr(
  c: Context,
  status: ContentfulStatusCode,
  body: object,
  headers?: Record<string, string>,
) {
  const res = c.json(body, status);
  if (headers !== undefined) {
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  }
  return res;
}

/**
 * Distinguish infra-fault RetrieverError variants (operator-fixable → 503 +
 * Retry-After) from client-shape RetrieverError variants (caller-fixable → 422).
 *
 * Infra messages from `looprag-core/retrievers`:
 *  - "embedder dimensions do not match schema" — deploy/config issue
 *  - "row failed ScoredChunkSchema validation" — lib/db contract drift
 *
 * Everything else (filter shape, depth cap, missing field) is client error.
 */
export function isInfraRetrieverError(err: RetrieverError): boolean {
  const m = err.message;
  return (
    m.includes('dimensions do not match') ||
    m.includes('ScoredChunkSchema validation')
  );
}
