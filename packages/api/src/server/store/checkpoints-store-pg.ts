/**
 * Per-stage checkpoint store for the document ingest pipeline (T3.3).
 * Backed by the `document_checkpoints` table from T1.2 (unique
 * `(doc_id, stage_name)` enforces idempotency at DB level).
 *
 * Writes happen AFTER each pipeline stage completes (parsing →
 * embedding → storing); reads happen at POST `/retry` to skip already-
 * completed stages and avoid re-paying OpenAI embedding cost per ADR D6.
 *
 * `writeCheckpoint` uses `INSERT ... ON CONFLICT DO NOTHING` so retry
 * jobs that re-emit the same (doc_id, stage_name) are no-ops rather
 * than errors — defensive layering over the worker's own read-skip
 * logic. The unique idx remains the SoT for "stage was completed".
 *
 * @see T1.2 schema (document_checkpoints + unique (doc_id, stage_name))
 * @see ADR D3 (state machine + per-stage checkpoints)
 * @see ADR D6 (partial-failure recovery — checkpoints enable skip-completed)
 * @see T2.4 IngestStage type (the stage_name values that land here)
 */
import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { document_checkpoints, type DocumentCheckpointRow } from 'looprag-core/vectorstore';
import type { Pool } from 'pg';

import type { IngestStage } from '../ingest/ingest-state-machine.js';

import type { Checkpoint, CheckpointsRepository } from './checkpoints-store.js';

// r5 L3: the Checkpoint + CheckpointsRepository port now live in
// checkpoints-store.ts (matching every other store's port/adapter pair).
// Re-exported here so existing `from './checkpoints-store-pg.js'` type
// importers keep resolving unchanged.
export type { Checkpoint, CheckpointsRepository } from './checkpoints-store.js';

/**
 * Convert a Drizzle row to the Checkpoint shape. Pure helper exposed
 * with `_` prefix for unit-test access (collections-store-pg precedent).
 */
export function _mapRow(row: DocumentCheckpointRow): Checkpoint {
  return {
    doc_id: row.doc_id,
    stage_name: row.stage_name,
    output_ref: row.output_ref,
    completed_at: row.completed_at.toISOString(),
  };
}

/**
 * Stable ascending sort by `completed_at`. Returns a NEW array — does
 * NOT mutate the input. Used inside `readCheckpoints` post-fetch to
 * pin the contract even if DB ORDER BY drifts.
 */
export function _sortByCompletedAtAsc<T extends { completed_at: Date }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const at = a.completed_at.getTime();
    const bt = b.completed_at.getTime();
    return at < bt ? -1 : at > bt ? 1 : 0;
  });
}

/**
 * Extract just the stage_name values from a Checkpoint[]. Used by
 * `listCompletedStages` to derive the lightweight worker view from the
 * fuller read result.
 */
export function _extractCompletedStages(checkpoints: Checkpoint[]): string[] {
  return checkpoints.map((c) => c.stage_name);
}

export function createPostgresCheckpointsRepository(pool: Pool): CheckpointsRepository {
  const db = drizzle(pool);

  return {
    async writeCheckpoint(
      workspaceId: string,
      docId: string,
      stage: IngestStage,
      outputRef: string | null,
    ): Promise<void> {
      // ON CONFLICT DO NOTHING — duplicate write (re-enqueued retry,
      // worker race) is a no-op. The unique (doc_id, stage_name) idx
      // enforces uniqueness; this clause just keeps the call idempotent
      // for callers.
      await db
        .insert(document_checkpoints)
        .values({
          doc_id: docId,
          workspace_id: workspaceId,
          stage_name: stage,
          output_ref: outputRef,
        })
        .onConflictDoNothing();
    },

    async readCheckpoints(workspaceId: string, docId: string): Promise<Checkpoint[]> {
      const rows = await db
        .select()
        .from(document_checkpoints)
        .where(
          and(
            eq(document_checkpoints.workspace_id, workspaceId),
            eq(document_checkpoints.doc_id, docId),
          ),
        )
        .orderBy(asc(document_checkpoints.completed_at));
      return _sortByCompletedAtAsc(rows).map(_mapRow);
    },

    async listCompletedStages(workspaceId: string, docId: string): Promise<string[]> {
      const checkpoints = await this.readCheckpoints(workspaceId, docId);
      return _extractCompletedStages(checkpoints);
    },
  };
}
