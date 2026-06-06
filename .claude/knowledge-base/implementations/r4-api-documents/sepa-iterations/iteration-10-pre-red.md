# SEPA — Iteration 10 (resumed) / Task T3.1 / Phase PRE-RED

**MODE:** TIGHT (self-SEPA — Phase 3 opens; mirror collections-store pattern)
**Verdict:** PROCEED

## Locked decisions before RED
1. **Document shape** (per schema R0.2 + T1.2 additions):
   ```ts
   Document = {
     id: doc_<cuid2>, collection_id, status: DocumentStatus, name,
     source_type: 'raw' | 'url', source_uri: string | null,
     sha256_hash: string, idempotency_key: string | null,
     metadata: Record, created_at, updated_at
   }
   ```
2. **Imports DocumentStatus from `../lib/ingest-state-machine.js`** (no duplicate type def).
3. **Interface DocumentsRepository** (6 methods per plan):
   - `create(input): Promise<Document>` — assigns id = doc_<cuid2>, status='pending' initial, created_at/updated_at = now
   - `get(id): Promise<Document | undefined>`
   - `list({collection_id?}): Promise<Document[]>` — filter by collection
   - `update(id, input): Promise<Document | undefined>` — partial; updated_at refreshed
   - `delete(id): Promise<boolean>`
   - `checkContentHash(collection_id, sha256_hash): Promise<Document | undefined>` — D5 idempotency lookup (only matches sha256_hash !== '')
4. **In-memory impl** returns Promise.resolve(sync ops) — same honesty pattern as collections-store.
5. **Tests in `packages/api/tests/contract/documents.contract.test.ts`** (per plan) — exercise repo directly (no HTTP yet; T4.2 ships handlers).
6. **6+ contract tests** verbatim per plan: happy create, get, list, update, delete, checkContentHash idempotency match.
7. **Mirror collections-store conventions** — ID_PREFIX = 'doc_', Object.freeze metadata default, async interface despite sync ops.

## Watchouts
- `checkContentHash` MUST skip sentinel `sha256_hash === ''` (per T1.2 partial unique idx semantics — legacy R1.5 inserts use '' default; they don't trigger EC-2 dedupe).
- Status defaults to 'pending' on create — caller transitions to 'processing' via update.
- source_uri required when source_type='url' (CHECK constraint in DB; in-memory validates).
