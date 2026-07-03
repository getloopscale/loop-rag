/**
 * Postgres-backed documents store. Implements `DocumentsRepository`
 * (T3.1) against the `documents` table defined in `@usetheo/rag/vectorstore`
 * (schema R0.2 + T1.2 additions). DIP wiring: injected by `createApp({pool})`
 * when a `pg.Pool` is present; falls back to in-memory sibling otherwise.
 *
 * Mirrors `collections-store-pg.ts` shape:
 *  - `db.transaction` + `SELECT FOR UPDATE` in `update` for lost-update
 *    safety (status changes are concurrency-sensitive at the EC-3 cancel
 *    path).
 *  - Pure helpers (`_mapRow`, `_validateStateTransition`) exported with
 *    `_` prefix for unit-test access without mocking Drizzle.
 *
 * Slice-mínimo Document shape (T3.1) is a subset of the DB schema. Extra
 * DB columns (current_step, external_id, size_bytes, page_count,
 * chunk_count, errors) receive defaults at INSERT and are ignored at
 * SELECT. The full surface lands when handlers in T4.2 + observability
 * follow-ups need them.
 *
 * @see ADR D4 + D5 (idempotency on (collection_id, sha256_hash))
 * @see T1.2 schema additions (sha256_hash sentinel + partial idxs)
 * @see T2.4 state machine (canTransition source — wrapped by _validateStateTransition)
 * @see T3.1 documents-store.ts (interface + in-memory sibling)
 */
import { createId } from '@paralleldrive/cuid2';
import { documents, type DocumentRow } from '@usetheo/rag/vectorstore';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { canTransition, type DocumentStatus } from '../ingest/ingest-state-machine.js';

import type {
  CreateDocumentInput,
  Document,
  DocumentsRepository,
  ExpectedDocumentState,
  ListDocumentsOptions,
  UpdateDocumentInput,
  UpdateIfUnchangedOutcome,
} from './documents-store.js';

const ID_PREFIX = 'doc_';

/**
 * Convert a Drizzle row to the slice-mínimo Document shape. Status is cast
 * via type assertion — the lib schema stores `text` while the api layer
 * narrows to the 5-state `DocumentStatus` union (lib still 4-state per
 * T2.4 followup note; api-side superset is intentional per EC-3
 * absorption).
 */
export function _mapRow(row: DocumentRow): Document {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    collection_id: row.collection_id,
    status: row.status as DocumentStatus,
    name: row.name,
    source_type: row.source_type as 'raw' | 'url',
    source_uri: row.source_uri,
    sha256_hash: row.sha256_hash,
    idempotency_key: row.idempotency_key,
    external_id: row.external_id,
    version: row.version,
    metadata: (row.metadata as Record<string, unknown> | null) ?? {},
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/**
 * Pure-function status transition validator. Wraps `canTransition` from
 * T2.4 state machine — kept as a thin helper here so `documents-store-pg`
 * tests can pin the contract without importing the state machine directly
 * from the test seam. Returns boolean (not throws) — caller (the `update`
 * method) decides 422 vs HALT semantics.
 */
export function _validateStateTransition(
  from: DocumentStatus,
  to: DocumentStatus,
): boolean {
  return canTransition(from, to);
}

export function createPostgresDocumentsRepository(pool: Pool): DocumentsRepository {
  const db = drizzle(pool);

  return {
    async create(workspaceId: string, input: CreateDocumentInput): Promise<Document> {
      // F-db-7 absorbed: 9 fields explicitly supplied; 6 fields fall to
      // DB defaults intentionally (slice-mínimo Document shape does not
      // surface them):
      //   - current_step: NULL (nullable; T3.3 checkpoints carry per-stage
      //     progress, current_step is a denormalised cache to be wired by
      //     the r4-api-worker-pipeline-wiring backlog slice).
      //   - external_id: NULL (nullable; caller-supplied idempotency-axis
      //     parallel to idempotency_key; partial unique idx allows null).
      //   - size_bytes / page_count / chunk_count: NULL (nullable; written
      //     by the real pipeline.ingest stages, not the placeholder).
      //   - errors: ARRAY[]::text[] (DB default; worker writes parsing /
      //     embedding errors as a text[] when r4-api-worker-pipeline-wiring
      //     ships; today no caller writes to it).
      // When the wiring slice lands and any of these become hot-path,
      // surface them via CreateDocumentInput at that point.
      const id = `${ID_PREFIX}${createId()}`;
      const [row] = await db
        .insert(documents)
        .values({
          id,
          // r4-api-workspace-isolation: stamp the owning workspace from the
          // Principal — never from the request body.
          workspace_id: workspaceId,
          collection_id: input.collection_id,
          status: 'pending',
          name: input.name,
          source_type: input.source_type,
          source_uri: input.source_uri ?? null,
          sha256_hash: input.sha256_hash,
          idempotency_key: input.idempotency_key ?? null,
          // M11 ingest-robustness: external_id is no longer dropped at this
          // boundary — it is the caller's stable document identity that drives
          // the re-ingest path. `version` falls to the DB default (1).
          external_id: input.external_id ?? null,
          metadata: input.metadata ?? {},
        })
        .returning();
      if (row === undefined) {
        throw new Error('PostgresDocumentsRepository.create: INSERT returned no row');
      }
      return _mapRow(row);
    },

    async get(workspaceId: string, id: string): Promise<Document | undefined> {
      const rows = await db
        .select()
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
        .limit(1);
      const row = rows[0];
      return row === undefined ? undefined : _mapRow(row);
    },

    async list(workspaceId: string, opts?: ListDocumentsOptions): Promise<Document[]> {
      const where =
        opts?.collection_id === undefined
          ? eq(documents.workspace_id, workspaceId)
          : and(
              eq(documents.workspace_id, workspaceId),
              eq(documents.collection_id, opts.collection_id),
            );
      const rows = await db
        .select()
        .from(documents)
        .where(where)
        .orderBy(asc(documents.created_at));
      return rows.map(_mapRow);
    },

    async update(
      workspaceId: string,
      id: string,
      input: UpdateDocumentInput,
    ): Promise<Document | undefined> {
      // SELECT FOR UPDATE serializes concurrent PATCHes on the same row;
      // mirrors collections-store-pg pattern. Status transitions validated
      // via _validateStateTransition before the UPDATE fires.
      return db.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .for('update')
          .limit(1);
        const existingRow = existing[0];
        if (existingRow === undefined) return undefined;

        if (
          input.status !== undefined &&
          input.status !== (existingRow.status as DocumentStatus) &&
          !_validateStateTransition(existingRow.status as DocumentStatus, input.status)
        ) {
          throw new Error(
            `PostgresDocumentsRepository.update: invalid transition ${existingRow.status} -> ${input.status}`,
          );
        }

        const [updated] = await tx
          .update(documents)
          .set({
            name: input.name ?? existingRow.name,
            status: input.status ?? (existingRow.status as DocumentStatus),
            source_uri:
              input.source_uri === undefined ? existingRow.source_uri : input.source_uri,
            metadata: input.metadata ?? (existingRow.metadata as Record<string, unknown>),
            updated_at: new Date(),
          })
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .returning();
        return updated === undefined ? undefined : _mapRow(updated);
      });
    },

    async updateIfUnchanged(
      workspaceId: string,
      id: string,
      input: UpdateDocumentInput,
      expected: ExpectedDocumentState,
    ): Promise<UpdateIfUnchangedOutcome> {
      // Optimistic compare-and-set (issue #71): the SAME SELECT FOR UPDATE that
      // serializes `update` also serializes two racing re-ingests here — the
      // second caller blocks until the first commits, then observes the mutated
      // (status, job_id) and returns `conflict` instead of clobbering. The write
      // never spans the multi-second URL fetch: the caller fetches FIRST, then
      // calls this with the state it observed pre-fetch.
      return db.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .for('update')
          .limit(1);
        const existingRow = existing[0];
        if (existingRow === undefined) return { outcome: 'not_found' };

        const meta = existingRow.metadata as Record<string, unknown> | null;
        const curJobId = typeof meta?.['job_id'] === 'string' ? meta['job_id'] : null;
        if ((existingRow.status as DocumentStatus) !== expected.status || curJobId !== expected.jobId) {
          return { outcome: 'conflict' };
        }

        if (
          input.status !== undefined &&
          input.status !== (existingRow.status as DocumentStatus) &&
          !_validateStateTransition(existingRow.status as DocumentStatus, input.status)
        ) {
          throw new Error(
            `PostgresDocumentsRepository.updateIfUnchanged: invalid transition ${existingRow.status} -> ${input.status}`,
          );
        }

        const [updated] = await tx
          .update(documents)
          .set({
            name: input.name ?? existingRow.name,
            status: input.status ?? (existingRow.status as DocumentStatus),
            source_uri:
              input.source_uri === undefined ? existingRow.source_uri : input.source_uri,
            metadata: input.metadata ?? (existingRow.metadata as Record<string, unknown>),
            updated_at: new Date(),
          })
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .returning();
        if (updated === undefined) return { outcome: 'conflict' };
        return { outcome: 'updated', document: _mapRow(updated) };
      });
    },

    async delete(workspaceId: string, id: string): Promise<boolean> {
      const deleted = await db
        .delete(documents)
        .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
        .returning({ id: documents.id });
      return deleted.length > 0;
    },

    async deleteAtomic(
      workspaceId: string,
      id: string,
      transitionToDeleting: boolean,
    ): Promise<boolean> {
      // F-db-2 fix: SELECT FOR UPDATE + (optional UPDATE status='deleting')
      // + DELETE in ONE transaction. Concurrent DELETEs on the same row
      // serialise on the row lock; the worker's per-stage status check
      // observes status='deleting' before the row vanishes (cascade FK
      // cleans up checkpoints atomically).
      return db.transaction(async (tx) => {
        const existing = await tx
          .select({ id: documents.id, status: documents.status })
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .for('update')
          .limit(1);
        if (existing[0] === undefined) return false;
        if (transitionToDeleting) {
          await tx
            .update(documents)
            .set({ status: 'deleting', updated_at: new Date() })
            .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)));
        }
        const deleted = await tx
          .delete(documents)
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .returning({ id: documents.id });
        return deleted.length > 0;
      });
    },

    async checkContentHash(
      workspaceId: string,
      collection_id: string,
      sha256_hash: string,
    ): Promise<Document | undefined> {
      // Sentinel '' MUST NOT match (mirrors partial unique idx semantics
      // from T1.2: documents_collection_sha256_unique WHERE sha256_hash != '').
      if (sha256_hash === '') return undefined;
      const rows = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.workspace_id, workspaceId),
            eq(documents.collection_id, collection_id),
            eq(documents.sha256_hash, sha256_hash),
            // F-db-6 absorbed: belt-and-suspenders alongside the early
            // return above. The `ne(...)` documents the contract with the
            // partial unique idx `WHERE sha256_hash != ''` at the SQL
            // layer; Postgres planner collapses `eq(x,$1) AND ne(x,'')`
            // to `eq` when $1 != '' so the runtime cost is zero. Keeps
            // the safety even if a future caller bypasses the early
            // return by composing `eq+and` directly.
            ne(documents.sha256_hash, ''),
          ),
        )
        .limit(1);
      const row = rows[0];
      return row === undefined ? undefined : _mapRow(row);
    },

    async checkIdempotencyKey(
      workspaceId: string,
      collection_id: string,
      idempotency_key: string,
    ): Promise<Document | undefined> {
      // F-dom-6 fix: mirror checkContentHash shape for the second dedupe
      // axis. Partial unique idx documents_collection_idempotency_unique
      // is `WHERE idempotency_key IS NOT NULL`, so empty string is NOT
      // a sentinel here — caller passes empty string only when key is
      // structurally invalid (cheap fail-fast).
      if (idempotency_key === '') return undefined;
      const rows = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.workspace_id, workspaceId),
            eq(documents.collection_id, collection_id),
            eq(documents.idempotency_key, idempotency_key),
          ),
        )
        .limit(1);
      const row = rows[0];
      return row === undefined ? undefined : _mapRow(row);
    },

    async checkExternalId(
      workspaceId: string,
      collection_id: string,
      external_id: string,
    ): Promise<Document | undefined> {
      // M11 ingest-robustness (ADR D2): scoped by (workspace_id, collection_id)
      // per the partial unique idx documents_collection_external_id_unique
      // WHERE external_id IS NOT NULL. Empty string is a structural fail-fast
      // sentinel (never a real external_id), so it MUST NOT match.
      if (external_id === '') return undefined;
      const rows = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.workspace_id, workspaceId),
            eq(documents.collection_id, collection_id),
            eq(documents.external_id, external_id),
          ),
        )
        .limit(1);
      const row = rows[0];
      return row === undefined ? undefined : _mapRow(row);
    },

    async updateWithVersionBump(
      workspaceId: string,
      id: string,
      input: CreateDocumentInput,
    ): Promise<Document | undefined> {
      // M11 ingest-robustness (ADR D2): update-in-place on an external_id
      // re-ingest with changed content. SELECT FOR UPDATE serialises concurrent
      // re-ingests on the same row (mirrors `update`); the counter is bumped
      // via `version + 1` so a lost update cannot skip a revision. Status resets
      // to 'pending' so the worker re-processes the new content.
      return db.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .for('update')
          .limit(1);
        const existingRow = existing[0];
        if (existingRow === undefined) return undefined;

        const [updated] = await tx
          .update(documents)
          .set({
            name: input.name,
            source_type: input.source_type,
            source_uri: input.source_uri ?? null,
            sha256_hash: input.sha256_hash,
            metadata: input.metadata ?? (existingRow.metadata as Record<string, unknown>),
            status: 'pending',
            version: sql`${documents.version} + 1`,
            updated_at: new Date(),
          })
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .returning();
        return updated === undefined ? undefined : _mapRow(updated);
      });
    },
  };
}
