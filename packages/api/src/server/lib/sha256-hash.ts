import { createHash } from 'node:crypto';

/**
 * Compute SHA-256 hex digest of the given content for D5 content-hash
 * idempotency. Strings are hashed as UTF-8 (`createHash` Node default for
 * string input) — cross-SDK / cross-language idempotency depends on this
 * encoding being stable. The hex digest is the dedupe key keyed on
 * `(collection_id, sha256_hash)` in `packages/rag/src/vectorstore/schema.ts`
 * (T1.2 / SHA `7cb0fb8`); the T4.2 handler consumes this BEFORE INSERT
 * and the partial unique idx `documents_collection_sha256_unique` enables
 * EC-2 race recovery (try/catch on 23505 → re-query → `X-Idempotent: cached`).
 *
 * @see ADR D4 (SHA256 content-hash idempotency) in plan r4-api-documents v1.3
 * @see ADR D5 (idempotency keyed on (collection_id, sha256_hash))
 */
export function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}
