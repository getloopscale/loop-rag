/**
 * Shared pipeline type contracts for the async ingest worker.
 *
 * r5-api-server-structure-reorg L2: `PipelineCtx` and `ExecuteStageFn` were
 * previously declared in `worker.ts` and imported back (as `import type`) by
 * `worker-stage-executor.ts`, which `madge` flagged as a (type-only, harmless)
 * cycle. Hosting them here breaks that cycle: both `worker.ts` and
 * `worker-stage-executor.ts` now depend on this leaf module, not on each other.
 */
import type { IngestStage } from './server/ingest/ingest-state-machine.js';
import type { Document } from './server/store/documents-store.js';

/**
 * r4-api-worker-pipeline-wiring T3.1 — inter-stage envelope threaded by
 * the worker through STAGES iteration. Each call to `executeStage`
 * receives the previous stage's `ctx` and returns the updated `ctx`.
 *
 * EC-3 propagation: `aborted=true` is the storeStage sentinel the
 * orchestrator reads to skip the final `status='ready'` transition.
 */
export interface PipelineCtx {
  parsed?: unknown;
  chunked?: unknown;
  embedded?: unknown;
  stored?: unknown;
  aborted?: boolean;
}

/**
 * r4-api-worker-pipeline-wiring T3.1 + T3.3 — executeStage signature
 * extended with `ctx` (inter-stage envelope, threaded by worker) and
 * `opts.signal` (AbortSignal from per-job AbortController per T3.2).
 *
 * Returns `{outputRef, ctx}` so the worker writes checkpoints AND
 * threads the updated ctx into the next stage.
 *
 * EC-5 absorbed: implementations MUST throw on unknown stage names
 * (fail-fast loud vs silent corruption).
 */
export type ExecuteStageFn = (
  stage: IngestStage,
  doc: Document,
  ctx: PipelineCtx,
  opts?: { signal?: AbortSignal },
) => Promise<{ outputRef: string | null; ctx: PipelineCtx }>;
