/**
 * CheckpointsRepository port for the document ingest pipeline.
 *
 * r5-api-server-structure-reorg L3: every other store pairs a `*-store.ts`
 * interface (the port) with a `*-store-pg.ts` adapter; checkpoints previously
 * declared its interface inline in the PG adapter. This file restores the
 * convention — the worker (application layer) depends on this port, not on the
 * concrete PG implementation.
 *
 * @see store/checkpoints-store-pg.ts (the Postgres adapter that implements this)
 * @see ADR D3 (state machine + per-stage checkpoints)
 */
import type { IngestStage } from '../ingest/ingest-state-machine.js';

export interface Checkpoint {
  readonly doc_id: string;
  readonly stage_name: string;
  readonly output_ref: string | null;
  readonly completed_at: string;
}

export interface CheckpointsRepository {
  // issue #60 — workspaceId scopes every checkpoint write/read at the store layer.
  writeCheckpoint(
    workspaceId: string,
    docId: string,
    stage: IngestStage,
    outputRef: string | null,
  ): Promise<void>;
  readCheckpoints(workspaceId: string, docId: string): Promise<Checkpoint[]>;
  listCompletedStages(workspaceId: string, docId: string): Promise<string[]>;
}
