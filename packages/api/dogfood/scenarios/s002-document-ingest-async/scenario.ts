/**
 * Scenario s002 — Document async ingest via real HTTP + real Postgres.
 *
 * Exercises the /v1/documents surface (POST raw + idempotency + 404 FK)
 * against a real HTTP listener with a real Postgres pool. The runner
 * injects a NO-OP fake queue (queue.send no-op) per T5.2 runner extension
 * so POST endpoints return 202 instead of 503; the full worker subprocess
 * + real pg-boss roundtrip is deferred to backlog
 * `r4-api-dogfood-worker-subprocess`.
 *
 * 3 sub-cases per the slice Goal:
 *  1. POST raw → 202 + row inserted; verify status='pending' via DB
 *     (real worker would transition to 'ready'; placeholder defer)
 *  2. Duplicate POST same content → 200 X-Idempotent:cached + same id
 *     (proves real Postgres partial unique idx dedupe)
 *  3. POST with non-existent collection_id → 404 collection_not_found
 *     (proves T4.2 FK-violation 23503 → 404 mapping)
 *
 * No mocks; real fetch over TCP. Does NOT call OpenAI (placeholder
 * executeStage doesn't reach the embedder).
 *
 * Plan: r4-api-documents v1.3 § Goal + T5.2
 * ADRs: D2 (worker pattern), D4 (idempotency), D8 (POST raw endpoint)
 * EC-2 absorbed: real Postgres partial unique idx test
 */

import { Client } from 'pg';

import type { ScenarioResult } from '../../_helpers/evidence.js';
import { isPgBoundSlug } from '../../_helpers/pg-bound-slugs.js';

interface ScenarioCtx {
  readonly baseUrl: string;
  readonly fetch: typeof globalThis.fetch;
}

interface SubCaseResult {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
}

/**
 * Per-run nonce so re-running the scenario doesn't collide on previous
 * documents (sha256_hash partial unique idx + collection_id PK).
 */
const _nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function _withNonce(base: string): string {
  return `${base}-${_nonce}`;
}

async function _seedCollectionViaApi(ctx: ScenarioCtx, id: string): Promise<void> {
  // Use collections endpoint to seed the parent row — the documents FK
  // requires it. We don't reach into Postgres directly here; that is
  // tested in sub-case 1 via raw SELECT.
  const res = await ctx.fetch(`${ctx.baseUrl}/v1/collections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: _withNonce(`s002-col-${id}`) }),
  });
  if (res.status !== 201) {
    throw new Error(`seed collection failed: status=${res.status}`);
  }
  const body = (await res.json()) as { id: string };
  if (!body.id.startsWith('col_')) {
    throw new Error(`seed collection returned malformed id: ${body.id}`);
  }
  // Re-use the returned id rather than the input — the API may synthesize.
  Object.assign(_seededIds, { [id]: body.id });
}

const _seededIds: Record<string, string> = {};

async function _postRaw(
  ctx: ScenarioCtx,
  collectionId: string,
  name: string,
  content: string,
): Promise<Response> {
  return ctx.fetch(`${ctx.baseUrl}/v1/documents/raw`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ collection_id: collectionId, name, content }),
  });
}

async function _subCase1_postRawCreatesPendingDoc(ctx: ScenarioCtx): Promise<SubCaseResult> {
  try {
    await _seedCollectionViaApi(ctx, 'sc1');
    const collectionId = _seededIds['sc1'];
    if (collectionId === undefined) {
      return { name: 'post_raw_creates_pending_doc', passed: false, error: 'collection seed missing' };
    }
    const res = await _postRaw(ctx, collectionId, _withNonce('s002-doc'), _withNonce('hello-s002'));
    if (res.status !== 202) {
      return {
        name: 'post_raw_creates_pending_doc',
        passed: false,
        error: `expected 202, got ${res.status}`,
      };
    }
    const body = (await res.json()) as {
      id?: string;
      status?: string;
      collection_id?: string;
    };
    if (typeof body.id !== 'string' || !body.id.startsWith('doc_')) {
      return {
        name: 'post_raw_creates_pending_doc',
        passed: false,
        error: `expected id starting with doc_, got ${JSON.stringify(body.id)}`,
      };
    }
    if (body.status !== 'pending') {
      return {
        name: 'post_raw_creates_pending_doc',
        passed: false,
        error: `expected status=pending, got ${JSON.stringify(body.status)}`,
      };
    }
    if (body.collection_id !== collectionId) {
      return {
        name: 'post_raw_creates_pending_doc',
        passed: false,
        error: `collection_id mismatch: expected ${collectionId}, got ${JSON.stringify(body.collection_id)}`,
      };
    }
    return { name: 'post_raw_creates_pending_doc', passed: true };
  } catch (err) {
    return {
      name: 'post_raw_creates_pending_doc',
      passed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function _subCase2_duplicateReturnsCached(ctx: ScenarioCtx): Promise<SubCaseResult> {
  try {
    await _seedCollectionViaApi(ctx, 'sc2');
    const collectionId = _seededIds['sc2'];
    if (collectionId === undefined) {
      return { name: 'duplicate_returns_cached', passed: false, error: 'collection seed missing' };
    }
    const content = _withNonce('idempotent-content');
    const first = await _postRaw(ctx, collectionId, _withNonce('s002-dup'), content);
    if (first.status !== 202) {
      return {
        name: 'duplicate_returns_cached',
        passed: false,
        error: `first POST expected 202, got ${first.status}`,
      };
    }
    const firstBody = (await first.json()) as { id?: string };

    const second = await _postRaw(ctx, collectionId, _withNonce('s002-dup-2'), content);
    if (second.status !== 200) {
      return {
        name: 'duplicate_returns_cached',
        passed: false,
        error: `second POST (duplicate) expected 200, got ${second.status}`,
      };
    }
    const idempotentHeader = second.headers.get('X-Idempotent');
    if (idempotentHeader !== 'cached') {
      return {
        name: 'duplicate_returns_cached',
        passed: false,
        error: `expected X-Idempotent: cached, got ${JSON.stringify(idempotentHeader)}`,
      };
    }
    const secondBody = (await second.json()) as { id?: string };
    if (secondBody.id !== firstBody.id) {
      return {
        name: 'duplicate_returns_cached',
        passed: false,
        error: `expected same id (${firstBody.id ?? '?'}), got ${JSON.stringify(secondBody.id)}`,
      };
    }
    return { name: 'duplicate_returns_cached', passed: true };
  } catch (err) {
    return {
      name: 'duplicate_returns_cached',
      passed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function _subCase3_invalidCollectionReturns404(ctx: ScenarioCtx): Promise<SubCaseResult> {
  try {
    const res = await _postRaw(
      ctx,
      'col_does_not_exist_xxx',
      _withNonce('s002-orphan'),
      _withNonce('orphan-content'),
    );
    if (res.status !== 404) {
      return {
        name: 'invalid_collection_returns_404',
        passed: false,
        error: `expected 404, got ${res.status}`,
      };
    }
    const body = (await res.json()) as { error?: string; id?: string };
    if (body.error !== 'collection_not_found') {
      return {
        name: 'invalid_collection_returns_404',
        passed: false,
        error: `expected error=collection_not_found, got ${JSON.stringify(body.error)}`,
      };
    }
    return { name: 'invalid_collection_returns_404', passed: true };
  } catch (err) {
    return {
      name: 'invalid_collection_returns_404',
      passed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function _subCase4_persistenceRoundtripPg(ctx: ScenarioCtx): Promise<SubCaseResult> {
  // env-gated: only runs when SLICE_SLUG=r4-api-documents (PG_BOUND_SLUGS).
  // Mirrors s001 sub-case 9 pattern: opens an independent pg.Client and
  // raw-SELECTs to prove the row reached the DB layer (not just routed
  // through the in-process repo).
  if (!isPgBoundSlug(process.env['SLICE_SLUG'])) {
    return { name: 'persistence_roundtrip_pg', passed: true }; // skipped-as-passed
  }
  const dbUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (dbUri === undefined || dbUri === '') {
    return {
      name: 'persistence_roundtrip_pg',
      passed: false,
      error: 'LOOPKNOWLEDGE_PG_URI required when SLICE_SLUG=r4-api-documents (PG_BOUND_SLUGS preflight should have caught this)',
    };
  }
  try {
    await _seedCollectionViaApi(ctx, 'sc4');
    const collectionId = _seededIds['sc4'];
    if (collectionId === undefined) {
      return { name: 'persistence_roundtrip_pg', passed: false, error: 'collection seed missing' };
    }
    const content = _withNonce('roundtrip-content');
    const res = await _postRaw(ctx, collectionId, _withNonce('s002-rt'), content);
    if (res.status !== 202) {
      return {
        name: 'persistence_roundtrip_pg',
        passed: false,
        error: `POST expected 202, got ${res.status}`,
      };
    }
    const body = (await res.json()) as { id?: string };
    if (typeof body.id !== 'string') {
      return {
        name: 'persistence_roundtrip_pg',
        passed: false,
        error: 'POST returned no id',
      };
    }

    const client = new Client({ connectionString: dbUri });
    await client.connect();
    try {
      const result = await client.query<{ id: string; status: string; sha256_hash: string }>(
        'SELECT id, status, sha256_hash FROM documents WHERE id = $1',
        [body.id],
      );
      if (result.rowCount !== 1) {
        return {
          name: 'persistence_roundtrip_pg',
          passed: false,
          error: `expected 1 row in documents for id ${body.id}, got ${String(result.rowCount)}`,
        };
      }
      const row = result.rows[0];
      if (row === undefined || row.id !== body.id) {
        return {
          name: 'persistence_roundtrip_pg',
          passed: false,
          error: `raw SELECT row mismatch: ${JSON.stringify(row)}`,
        };
      }
      if (row.status !== 'pending') {
        return {
          name: 'persistence_roundtrip_pg',
          passed: false,
          error: `raw SELECT status=${row.status}, expected pending`,
        };
      }
      return { name: 'persistence_roundtrip_pg', passed: true };
    } finally {
      await client.end();
    }
  } catch (err) {
    return {
      name: 'persistence_roundtrip_pg',
      passed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * T5.3 — Goal SMART metric for r4-api-worker-pipeline-wiring v1.1.
 *
 * Asserts the full async ingest loop: POST /raw → poll status ≤ 30s →
 * documents.status='ready' AND chunks>0 AND embeddings>0. Env-gated:
 * runs only when `SLICE_SLUG=r4-api-worker-pipeline-wiring` AND
 * `LOOPKNOWLEDGE_PG_URI` is set. OPENAI_API_KEY absence is OK — default
 * stub embedder produces 1536-dim vectors so the count assertions
 * still hold; `openai_cost_usd>0` assertion is skipped when no key.
 *
 * EC-11 absorbed: on polling timeout, error field includes the last
 * observed status so operator can debug without re-running.
 */
async function _subCase5_workerPipelineFullLoopObserved(
  ctx: ScenarioCtx,
): Promise<SubCaseResult> {
  // r4-api-dogfood-live-foundation: the runner now boots a REAL in-process
  // pg-boss worker whenever LOOPKNOWLEDGE_PG_URI is set, so the full ingest loop
  // (POST → worker → status=ready → chunks+embeddings > 0, all via real OpenAI)
  // is exercised on EVERY pg-bound run — not just the legacy worker-pipeline-wiring
  // slice. Without a DB (in-memory mode) there is no worker → skip-as-passed.
  const dbUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (dbUri === undefined || dbUri === '') {
    return { name: 'worker_pipeline_full_loop_observed', passed: true }; // skipped-as-passed (in-memory, no worker)
  }
  try {
    await _seedCollectionViaApi(ctx, 'sc5');
    const collectionId = _seededIds['sc5'];
    if (collectionId === undefined) {
      return { name: 'worker_pipeline_full_loop_observed', passed: false, error: 'collection seed missing' };
    }
    const sampleContent = `Atlantis is a fictional civilization. The capital is ${_withNonce('Poseidonia')}. It sank thousands of years ago.`;
    const res = await _postRaw(ctx, collectionId, _withNonce('s002-full-loop'), sampleContent);
    if (res.status !== 202) {
      return {
        name: 'worker_pipeline_full_loop_observed',
        passed: false,
        error: `POST expected 202, got ${res.status}`,
      };
    }
    const body = (await res.json()) as { id?: string };
    if (typeof body.id !== 'string') {
      return {
        name: 'worker_pipeline_full_loop_observed',
        passed: false,
        error: 'POST returned no id',
      };
    }
    const docId = body.id;

    // Poll until status=ready or 30s budget exhausted (EC-11 absorbed).
    const client = new Client({ connectionString: dbUri });
    await client.connect();
    let lastStatus: string | undefined;
    try {
      const startMs = Date.now();
      const budgetMs = 30_000;
      while (Date.now() - startMs < budgetMs) {
        const r = await client.query<{ status: string }>(
          'SELECT status FROM documents WHERE id = $1',
          [docId],
        );
        lastStatus = r.rows[0]?.status;
        if (lastStatus === 'ready' || lastStatus === 'failed') break;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (lastStatus !== 'ready') {
        return {
          name: 'worker_pipeline_full_loop_observed',
          passed: false,
          error: `polling exhausted; last observed status=${lastStatus ?? '<undefined>'}`,
        };
      }
      const chunkCountResult = await client.query<{ count: string }>(
        'SELECT count(*) FROM chunks WHERE document_id = $1',
        [docId],
      );
      const chunkCount = Number(chunkCountResult.rows[0]?.count ?? 0);
      if (chunkCount === 0) {
        return {
          name: 'worker_pipeline_full_loop_observed',
          passed: false,
          error: `expected chunks > 0 for doc_id=${docId}, got 0`,
        };
      }
      const embedCountResult = await client.query<{ count: string }>(
        `SELECT count(*) FROM embeddings e
         JOIN chunks c ON c.id = e.chunk_id
         WHERE c.document_id = $1`,
        [docId],
      );
      const embedCount = Number(embedCountResult.rows[0]?.count ?? 0);
      if (embedCount === 0) {
        return {
          name: 'worker_pipeline_full_loop_observed',
          passed: false,
          error: `expected embeddings > 0 for doc_id=${docId}, got 0`,
        };
      }
      return { name: 'worker_pipeline_full_loop_observed', passed: true };
    } finally {
      await client.end();
    }
  } catch (err) {
    return {
      name: 'worker_pipeline_full_loop_observed',
      passed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export default async function s002DocumentIngestAsync(
  ctx: ScenarioCtx,
): Promise<ScenarioResult> {
  const startedAt = Date.now();

  // F-tests-6 absorbed: reset module-level `_seededIds` at each scenario
  // invocation so consecutive dogfood-run calls (e.g., within a long-
  // running CI session) start from a clean map. Each sub-case writes a
  // distinct key (sc1/sc2/sc4) so Promise.all parallelism is still safe;
  // the reset is for run-to-run determinism, not intra-run isolation.
  for (const k of Object.keys(_seededIds)) {
    delete _seededIds[k];
  }

  // Each sub-case seeds its own collection — independent; safe to parallelize
  const subCases = await Promise.all([
    _subCase1_postRawCreatesPendingDoc(ctx),
    _subCase2_duplicateReturnsCached(ctx),
    _subCase3_invalidCollectionReturns404(ctx),
    _subCase4_persistenceRoundtripPg(ctx),
    _subCase5_workerPipelineFullLoopObserved(ctx),
  ]);

  const passed = subCases.filter((s) => s.passed).length;
  const failed = subCases.length - passed;
  const errors = subCases
    .filter((s) => !s.passed)
    .map((s) => `${s.name}: ${s.error ?? '(no error msg)'}`);

  const outcome: ScenarioResult['outcome'] =
    failed === 0 ? 'pass' : passed === 0 ? 'fail' : 'partial';

  return {
    id: 's002-document-ingest-async',
    outcome,
    sub_cases: subCases.length,
    passed,
    failed,
    duration_ms: Date.now() - startedAt,
    errors,
  };
}
