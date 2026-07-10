/**
 * R1.5 `pipeline.ingest` implementation — REWRITTEN as thin orchestrator
 * over the 4 per-stage closures extracted in T1.1-T1.4.
 *
 * Plan: r4-api-worker-pipeline-wiring v1.1
 *   - ADR D1: per-stage closures architecture
 *   - ADR D4: lib stages NO LONGER `INSERT documents` or `UPDATE status`
 *             (document row creation is 100% api-handler-owned)
 *   - Q7 CONTROLLED BREAKING: `IngestInput.doc_id: string` REQUIRED
 *   - EC-4 absorbed: runtime guard rejects whitespace via trim().length===0
 *   - EC-10 absorbed: dim-mismatch guard checks vectors.length===0 BEFORE
 *                     vectors[0].length access (PipelineError, NOT TypeError)
 *   - EC-3 propagation: storeStage returns {aborted: true} → orchestrator
 *                       short-circuits cleanly (no further state writes;
 *                       caller's status machine handles the rest)
 *
 * Backward compat (Q5): `createAnswerPipeline().ingest()` public surface
 * is preserved. Only the INTERNAL composition changes — non-api callers
 * who already pass `doc_id` (atomically updated in T2.3) see no behavior
 * change in the happy path.
 *
 * @see EMBEDDINGS_DIM defensive guard inherited from R1.5 (mirrors pgvector
 *      schema column dimension)
 */

import { DEFAULT_EMBEDDING_DIM } from '../../contract/_shared/index.js';

import { chunkStage } from './stages/chunk-stage.js';
import { embedStage } from './stages/embed-stage.js';
import { extractStage } from './stages/extract-stage.js';
import { parseStage } from './stages/parse-stage.js';
import { storeStage } from './stages/store-stage.js';
import type { IngestInput, IngestResult, PipelineDeps } from './types.js';
import { PipelineError } from './types.js';

/** pgvector schema column dimension (R0.2). Embedder MUST emit vectors
 * of this length; otherwise the INSERT would fail at the DB layer. We
 * guard at the orchestrator boundary so callers see PipelineError not
 * pg constraint violation. */
const EMBEDDINGS_DIM = DEFAULT_EMBEDDING_DIM;

function validateDocId(doc_id: unknown): string {
  // EC-4 absorbed: whitespace-only is REJECTED. Without trim(), '   ' is
  // truthy and would propagate as garbage to storeStage → 23503 FK
  // violation → DLQ noise + cheap DoS vector.
  if (typeof doc_id !== 'string' || doc_id.trim().length === 0) {
    throw new PipelineError(
      'ingest requires non-empty (non-whitespace) input.doc_id',
      null,
      { doc_id },
    );
  }
  return doc_id;
}

function validateCollectionId(collection_id: unknown): string {
  if (typeof collection_id !== 'string' || collection_id.length === 0) {
    throw new PipelineError(
      'ingest requires a non-empty input.collection_id',
      null,
      { collection_id },
    );
  }
  return collection_id;
}

export async function ingestImpl(
  deps: PipelineDeps,
  input: IngestInput,
): Promise<IngestResult> {
  const doc_id = validateDocId(input.doc_id);
  const collection_id = validateCollectionId(input.collection_id);

  try {
    const parsed = await parseStage(
      { loader: deps.loader },
      input.sourceUri !== undefined
        ? { source: input.source, sourceUri: input.sourceUri }
        : { source: input.source },
    );
    const chunked = await chunkStage({ chunker: deps.chunker }, parsed);

    if (chunked.fragments.length === 0) {
      throw new PipelineError('ingest produced zero chunks', null, {
        doc_id,
        sourceUri: parsed.sourceUri,
      });
    }

    const embedded = await embedStage({ embedder: deps.embedder }, chunked);

    // EC-10 absorbed: empty vectors[] BEFORE [0].length access.
    if (embedded.vectors.length === 0) {
      throw new PipelineError(
        'embedder returned zero vectors for non-empty chunks',
        null,
        { doc_id, chunk_count: chunked.fragments.length },
      );
    }
    if (embedded.vectors[0]!.length !== EMBEDDINGS_DIM) {
      throw new PipelineError(
        'embedder dimensions do not match schema',
        null,
        {
          expected: EMBEDDINGS_DIM,
          actual: embedded.vectors[0]!.length,
          doc_id,
        },
      );
    }

    const stored = await storeStage(
      { pool: deps.pool },
      embedded,
      { doc_id, collection_id },
    );

    // EC-3 propagation: aborted sentinel = concurrent DELETE during store.
    // Orchestrator returns cleanly; caller's state machine handles the rest.
    if (stored.aborted === true) {
      return {
        doc_id,
        chunk_count: 0,
        embedding_dim: 0,
      };
    }

    // ROADMAP.md M19 (T2.2) — cheap graph extraction, flag-gated + best-effort.
    // Runs after store (needs persisted chunk ids). A failure here NEVER aborts the
    // ingest: the chunks are committed, the graph is a derived index. Off by default.
    if (deps.graphExtraction === true && deps.extractor !== undefined && deps.graphStore !== undefined) {
      try {
        await extractStage(
          { extractor: deps.extractor, graphStore: deps.graphStore, pool: deps.pool },
          { doc_id, collection_id },
        );
      } catch (err) {
        // Best-effort: the chunks are committed; the graph is a derived index. Surface a
        // stderr warning (loaders' precedent) and continue — extraction never aborts ingest.
        // eslint-disable-next-line no-console -- stderr warning; non-fatal graph-index degrade
        console.warn(
          `[graph-extract] extraction failed for doc ${doc_id}; chunks stored, graph skipped:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    return {
      doc_id,
      chunk_count: stored.chunk_count,
      embedding_dim: stored.embedding_dim,
    };
  } catch (e) {
    if (e instanceof PipelineError) throw e;
    // R1.5.x F-dom-1 fix (ADR D4): unwrap downstream domain errors so
    // callers can discriminate (preserved verbatim from prior orchestrator).
    if (
      e instanceof Error &&
      (e.name === 'LoaderError' ||
        e.name === 'ChunkerError' ||
        e.name === 'EmbedderError')
    ) {
      throw e;
    }
    throw new PipelineError('ingest failed', e, { doc_id });
  }
}
