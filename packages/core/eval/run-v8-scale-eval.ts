/**
 * ROADMAP-v8 M0 T3.1 — the corpus-scale measurement ORCHESTRATOR.
 *
 * The walking-skeleton deliverable that wires the Phase-1 bounded corpus + the
 * Phase-2 gold-free metric (`communityReportHitRate`, T2.1) into ONE repeatable
 * run (M0 DoD #4). It profiles ingest cost/time (D3), runs `strategy:'global'`
 * AND always-vector retrieval per case, and emits a per-stratum report:
 *   - FACTOID strata (local_fact / multi_hop, gold present) → recall@k for both
 *     strategies (via the pure `recallAtK`);
 *   - GLOBAL stratum (global_sensemaking, no gold — blueprint D1) → the gold-free
 *     `communityReportHitRate` for both strategies.
 * The stratum → metric ROUTING is the load-bearing correctness: a factoid case
 * MUST NOT get a hit-rate, and a global case MUST NOT get a recall.
 *
 * DIP (EC-1, `rules/architecture.md § 2`): `runV8ScaleEval` is PURE-CORE — the
 * retrieval fn, the datasets, and (optionally) the ingest + clock are INJECTED,
 * mirroring `run-live.ts`'s injected configs. Tests pass a deterministic fake
 * retrieve (no OpenAI/Postgres); the thin `main()` composes the REAL retrievers +
 * ingest (impure — composition-root exception). Report-assembly is factored into
 * `assembleReport` to keep this file well under the 500-LoC budget.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';

import type { Embedder } from '../src/domain/embedders/index.js';
import { communityReportHitRate, mean, recallAtK } from '../src/domain/eval/index.js';
import type { EvalCase, EvalDataset } from '../src/domain/eval/index.js';

/** Which retrieval strategy to score (blueprint: `strategy:'global'` vs always-vector). */
export type V8Strategy = 'global' | 'vector';

/** A retrieved result: its chunk id, plus optional community_id tag (the provably-non-fallback signal). */
export interface V8Retrieved {
  readonly chunk_id: string;
  readonly metadata?: { readonly community_id?: string };
}

/** Injected retrieval fn (EC-1 DIP seam) — one question, one strategy → retrieved chunks. */
export type V8RetrieveFn = (question: string, strategy: V8Strategy) => Promise<readonly V8Retrieved[]>;

/** Ingest profiling result — the D3 cost source + the corpus counts. */
export interface V8IngestResult {
  readonly counts: { readonly docs: number; readonly chunks: number; readonly communities: number };
  readonly cost: { readonly tokens_in: number; readonly tokens_out: number; readonly usd: number };
}

/** A factoid dataset carries a `matchOn` (gold ids are document_id in the committed corpus, EC-1). */
export type FactoidDataset = EvalDataset & { readonly matchOn?: 'id' | 'document_id' };

/** Injected dependencies (DIP). Only `retrieve` + the two datasets are required. */
export interface V8ScaleDeps {
  readonly retrieve: V8RetrieveFn;
  readonly factoidDataset: FactoidDataset;
  readonly globalDataset: EvalDataset;
  /** Optional ingest profiler; when absent, counts/cost tokens default to zero (skeleton mode). */
  readonly ingest?: () => Promise<V8IngestResult>;
  /** Injectable clock for deterministic elapsed_ms (default Date.now). */
  readonly now?: () => number;
}

/** Per-factoid-stratum metrics: recall for BOTH strategies (hit-rates undefined — routing invariant). */
export interface FactoidStratumReport {
  readonly recall_global: number;
  readonly recall_vector: number;
  readonly global_hit_rate?: undefined;
  readonly vector_hit_rate?: undefined;
}

/** The global stratum: community-hit-rate for BOTH strategies (recalls undefined — routing invariant). */
export interface GlobalStratumReport {
  readonly global_hit_rate: number;
  readonly vector_hit_rate: number;
  readonly recall_global?: undefined;
  readonly recall_vector?: undefined;
}

/** The full corpus-scale report. */
export interface V8ScaleReport {
  readonly per_stratum: {
    readonly local_fact: FactoidStratumReport;
    readonly multi_hop: FactoidStratumReport;
    readonly global_sensemaking: GlobalStratumReport;
  };
  readonly cost: { readonly tokens_in: number; readonly tokens_out: number; readonly usd: number; readonly elapsed_ms: number };
  readonly counts: { readonly docs: number; readonly chunks: number; readonly communities: number };
}

const ZERO_INGEST: V8IngestResult = {
  counts: { docs: 0, chunks: 0, communities: 0 },
  cost: { tokens_in: 0, tokens_out: 0, usd: 0 },
};

type FactoidStratum = 'local_fact' | 'multi_hop';

/** Mean recall over one factoid stratum for one strategy (empty stratum → 0, never NaN). */
async function recallForStratum(
  retrieve: V8RetrieveFn,
  cases: readonly EvalCase[],
  strategy: V8Strategy,
  k: number,
): Promise<number> {
  const recalls: number[] = [];
  for (const c of cases) {
    const retrieved = await retrieve(c.question, strategy);
    recalls.push(recallAtK(retrieved.map((r) => r.chunk_id), c.gold_chunk_ids, k));
  }
  return mean(recalls);
}

/** Retrieved global cases (with community_id metadata) for one strategy — feeds `communityReportHitRate`. */
async function retrieveGlobalCases(
  retrieve: V8RetrieveFn,
  cases: readonly EvalCase[],
  strategy: V8Strategy,
): Promise<{ stratum?: string; retrieved: readonly V8Retrieved[] }[]> {
  const out: { stratum?: string; retrieved: readonly V8Retrieved[] }[] = [];
  for (const c of cases) {
    const retrieved = await retrieve(c.question, strategy);
    // Only set `stratum` when present — exactOptionalPropertyTypes forbids an explicit `undefined`.
    out.push(c.stratum === undefined ? { retrieved } : { stratum: c.stratum, retrieved });
  }
  return out;
}

/**
 * Run the corpus-scale evaluation. PURE-CORE: everything impure (retrieval,
 * ingest, clock) is injected. Routes each stratum to its correct metric.
 */
export async function runV8ScaleEval(deps: V8ScaleDeps): Promise<V8ScaleReport> {
  const now = deps.now ?? Date.now;
  const t0 = now();

  // 1. Ingest (optional) — captures cost/time + counts (D3). Skeleton mode → zeros.
  const ingested = deps.ingest ? await deps.ingest() : ZERO_INGEST;

  // 2. Factoid strata → recall@k for both strategies (gold present).
  const kFactoid = deps.factoidDataset.k ?? 5;
  const factoidByStratum = (stratum: FactoidStratum): readonly EvalCase[] =>
    deps.factoidDataset.cases.filter((c) => c.stratum === stratum);

  const [lfGlobal, lfVector, mhGlobal, mhVector] = await Promise.all([
    recallForStratum(deps.retrieve, factoidByStratum('local_fact'), 'global', kFactoid),
    recallForStratum(deps.retrieve, factoidByStratum('local_fact'), 'vector', kFactoid),
    recallForStratum(deps.retrieve, factoidByStratum('multi_hop'), 'global', kFactoid),
    recallForStratum(deps.retrieve, factoidByStratum('multi_hop'), 'vector', kFactoid),
  ]);

  // 3. Global stratum → community-hit-rate for both strategies (no gold, blueprint D1).
  const globalCasesGlobal = await retrieveGlobalCases(deps.retrieve, deps.globalDataset.cases, 'global');
  const globalCasesVector = await retrieveGlobalCases(deps.retrieve, deps.globalDataset.cases, 'vector');
  const globalHit = communityReportHitRate(globalCasesGlobal);
  const vectorHit = communityReportHitRate(globalCasesVector);

  const elapsed_ms = now() - t0;

  return assembleReport({
    lfGlobal,
    lfVector,
    mhGlobal,
    mhVector,
    globalHit,
    vectorHit,
    ingested,
    elapsed_ms,
  });
}

/** Assemble the per-stratum report — factored out so `runV8ScaleEval` stays lean. */
function assembleReport(input: {
  lfGlobal: number;
  lfVector: number;
  mhGlobal: number;
  mhVector: number;
  globalHit: number;
  vectorHit: number;
  ingested: V8IngestResult;
  elapsed_ms: number;
}): V8ScaleReport {
  return {
    per_stratum: {
      local_fact: { recall_global: input.lfGlobal, recall_vector: input.lfVector },
      multi_hop: { recall_global: input.mhGlobal, recall_vector: input.mhVector },
      global_sensemaking: { global_hit_rate: input.globalHit, vector_hit_rate: input.vectorHit },
    },
    cost: {
      tokens_in: input.ingested.cost.tokens_in,
      tokens_out: input.ingested.cost.tokens_out,
      usd: input.ingested.cost.usd,
      elapsed_ms: input.elapsed_ms,
    },
    counts: input.ingested.counts,
  };
}

// ---------------------------------------------------------------------------
// Operator entrypoint (`pnpm --filter looprag eval:v8-scale`).
// Impure composition root — requires a live pgvector + OpenAI at runtime. The
// core above is import-side-effect-free; heavy infra is deferred-imported here.
// ---------------------------------------------------------------------------

const FACTOID_PATH = fileURLToPath(new URL('./datasets/v8-scale/2wiki-slice.json', import.meta.url));
const GLOBAL_PATH = fileURLToPath(new URL('./datasets/v8-scale/global-questions.json', import.meta.url));
const FACTOID_CORPUS_PATH = fileURLToPath(new URL('./datasets/v8-scale/2wiki-slice-corpus.json', import.meta.url));
const GLOBAL_CORPUS_PATH = fileURLToPath(new URL('./datasets/v8-scale/operation-dulce-corpus.json', import.meta.url));

/** A committed corpus file: `{ documents: [{ id, text }] }`. */
interface CorpusFile {
  readonly documents: readonly { readonly id: string; readonly text: string }[];
}

/** Declared budget (EC-2) — a WARN if exceeded, never a hard fail in this M0 skeleton. */
const BUDGET_ELAPSED_MS = 20 * 60 * 1000;
const BUDGET_USD = 5;

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** Deferred-imported infra deps main() composes (kept as a loose type to avoid importing pg types at top-level). */
export interface IngestInfra {
  readonly pool: Pool;
  readonly embedder: Embedder;
  readonly collectionId: string;
}

/**
 * Ingest BOTH committed corpora into a dedicated eval collection (impure — the
 * D3 cost source). Seeds documents/chunks/embeddings, then runs the graph +
 * community + report stages so `strategy:'global'` has community reports to hit.
 * Returns counts + a best-effort token/usd cost (M0 skeleton — refined in M4).
 */
export async function ingestV8Corpus(infra: IngestInfra): Promise<V8IngestResult> {
  const { makeId } = await import('../src/contract/_shared/id.js');
  const { createGraphStore, createCommunityStore } = await import('../src/domain/graph-store/index.js');
  const { createOpenAILlmProvider } = await import('../src/domain/llm-providers/index.js');
  const { createLlmGraphExtractor } = await import('../src/domain/extraction/index.js');
  const { extractStage, communitiesStage, communityReportsStage } = await import('../src/domain/pipeline/index.js');

  const { withLlmTimeout } = await import('./with-llm-timeout.js');

  const { pool, embedder, collectionId } = infra;
  const graphStore = createGraphStore(pool);
  const communityStore = createCommunityStore(pool);
  // HARDENING (v8 harness): wrap the real provider with a per-request timeout so a
  // single hanging OpenAI report call cannot stall the whole ingest indefinitely.
  // Default 30s, overridable via V8_LLM_TIMEOUT_MS. The extractor + reports stage
  // both go through this bounded provider.
  const llmTimeoutMs = Number.parseInt(process.env['V8_LLM_TIMEOUT_MS'] ?? '', 10);
  const llmProvider = withLlmTimeout(
    createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! }),
    Number.isInteger(llmTimeoutMs) && llmTimeoutMs > 0 ? llmTimeoutMs : 30_000,
  );
  const extractor = createLlmGraphExtractor({ llmProvider });

  // V8_MAX_DOCS bounds the ingest PER corpus (both factoid + global stay represented) — the M0
  // walking-skeleton run uses a small bound to stay within the ≤20-min/≤$5 budget; M1/M2 raise it (the
  // scale-law sweep varies exactly this N). Unset = full corpus.
  const maxDocs = Number.parseInt(process.env['V8_MAX_DOCS'] ?? '', 10);
  const cap = <T>(xs: readonly T[]): readonly T[] =>
    Number.isInteger(maxDocs) && maxDocs > 0 ? xs.slice(0, maxDocs) : xs;
  const docs = [
    ...cap(loadJson<CorpusFile>(FACTOID_CORPUS_PATH).documents),
    ...cap(loadJson<CorpusFile>(GLOBAL_CORPUS_PATH).documents),
  ];
  // Idempotent clean-slate: the corpus doc ids are FIXED (doc-2wiki-* / doc-dulce-*) and the
  // documents/chunks tables key globally on them, so a prior run's rows would collide on
  // chunks(document_id, index). Delete the corpus docs first (chunks + embeddings cascade) so the
  // harness is re-runnable. These ids are exclusive to this eval corpus, so the delete is scoped + safe.
  await infra.pool.query('DELETE FROM documents WHERE id = ANY($1)', [docs.map((d) => d.id)]);
  // Graph clean-slate (v8 M1): graph_edges/entities carry deterministic, collection-AGNOSTIC ids, so a
  // prior eval run's persistent graph rows collide on re-extraction (run 2 "failed to upsert graph edges").
  // The document delete above does NOT cascade to the graph tables. Clear the graph data of ALL prior
  // v8-scale-eval collections (scoped by name — never touches dogfood/other workspaces) so every run
  // extracts FRESH into a clean graph — the run-to-run variance the >=3-run rigor requires. Deleting
  // entities/communities cascades to edges + community_members (FK ON DELETE CASCADE).
  const evalCols = `(SELECT id FROM collections WHERE name LIKE 'v8-scale-eval-%')`;
  await infra.pool.query(`DELETE FROM graph_community_reports WHERE collection_id IN ${evalCols}`);
  await infra.pool.query(`DELETE FROM graph_communities WHERE collection_id IN ${evalCols}`);
  await infra.pool.query(`DELETE FROM graph_entities WHERE collection_id IN ${evalCols}`);
  await infra.pool.query(`DELETE FROM graph_extraction_cache WHERE collection_id IN ${evalCols}`);
  let chunks = 0;
  for (const doc of docs) {
    await pool.query(
      `INSERT INTO documents (id, collection_id, workspace_id, status, current_step, name, source_type, source_uri, size_bytes, chunk_count, metadata, errors) VALUES ($1,$2,'default','ready','done',$3,'raw','inline://x',0,1,'{}',ARRAY[]::text[]) ON CONFLICT (id) DO NOTHING`,
      [doc.id, collectionId, `${doc.id}.txt`],
    );
    const chunkId = makeId('chk');
    await pool.query(
      `INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text, metadata, token_count) VALUES ($1,$2,'default',$3,0,$4,'{}',0) ON CONFLICT (id) DO NOTHING`,
      [chunkId, doc.id, collectionId, doc.text],
    );
    const vec = await embedder.embed(doc.text);
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1,$2,'openai','text-embedding-3-small',$3,$4::vector)`,
      [makeId('emb'), chunkId, vec.length, `[${vec.join(',')}]`],
    );
    chunks += 1;
    await extractStage({ extractor, graphStore, pool }, { doc_id: doc.id, collection_id: collectionId });
  }
  // Build communities ONCE over the fully-ingested graph, not per-doc. communitiesStage re-clusters the
  // WHOLE collection graph + replaceCommunities on every call, so a per-doc call is O(docs²) redundant
  // (only the final community state matters for the eval); one call after extraction is O(docs) and yields
  // the identical final communities. Found by the M0 skeleton run degenerating at ~O(docs²).
  await communitiesStage({ communityStore, pool, seed: '42' }, { doc_id: docs[0]!.id, collection_id: collectionId });
  // HARDENING (v8 harness): bound community-report cost with a per-run token cap so
  // O(communities) report generation halts FAIL-CLOSED instead of running unbounded.
  // Default ~20000 tokens (lets a bounded skeleton run finish), overridable via
  // V8_REPORT_TOKEN_CAP (unset/invalid → default; explicit 0 → generate nothing).
  const reportTokenCapRaw = process.env['V8_REPORT_TOKEN_CAP'];
  const reportTokenCapParsed = Number.parseInt(reportTokenCapRaw ?? '', 10);
  const tokenCap =
    reportTokenCapRaw !== undefined && Number.isInteger(reportTokenCapParsed) && reportTokenCapParsed >= 0
      ? reportTokenCapParsed
      : 20_000;
  await communityReportsStage(
    { communityStore, llmProvider, embedder, pool, tokenCap },
    { doc_id: docs[0]!.id, collection_id: collectionId },
  );

  const communities = Number(
    (await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM graph_communities WHERE collection_id = $1', [collectionId])).rows[0]?.n ?? '0',
  );
  // M0 skeleton cost: token accounting is deferred to M4; report elapsed_ms (runtime metric) + counts here.
  return { counts: { docs: docs.length, chunks, communities }, cost: { tokens_in: 0, tokens_out: 0, usd: 0 } };
}

async function main(): Promise<void> {
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (!pgUri) throw new Error('LOOPKNOWLEDGE_PG_URI is not set — start pgvector and export the connection string.');
  if (!process.env['OPENAI_API_KEY']) throw new Error('OPENAI_API_KEY is not set — the real run uses the real API.');

  const { Pool } = await import('pg');
  const { makeId } = await import('../src/contract/_shared/id.js');
  const { createOpenAIEmbedder } = await import('../src/domain/embedders/index.js');
  const { createGlobalRetriever, createVectorRetriever } = await import('../src/domain/retrievers/index.js');
  const { RetrieveParamsSchema } = await import('../src/contract/retrieval/retrieve-params.js');

  // V8_MAX_CASES bounds the number of eval cases MEASURED per dataset (each case = 2 real retrievals).
  // The M0 skeleton run keeps it small to stay within budget; M1's rigorous measurement raises/removes it.
  // Unset = all cases.
  const maxCases = Number.parseInt(process.env['V8_MAX_CASES'] ?? '', 10);
  const capCases = <D extends { cases: readonly unknown[] }>(d: D): D =>
    Number.isInteger(maxCases) && maxCases > 0 ? { ...d, cases: d.cases.slice(0, maxCases) } : d;
  const factoidDataset = capCases(loadJson<FactoidDataset>(FACTOID_PATH));
  const globalDataset = capCases(loadJson<EvalDataset>(GLOBAL_PATH));

  const pool = new Pool({ connectionString: pgUri });
  const collectionId = makeId('col');
  try {
    await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
    await pool.query(
      // Unique per-run name — the collections table has a UNIQUE(workspace_id, name) constraint, so a
      // fixed name would collide across repeated runs. Suffix with the run's collection id.
      `INSERT INTO collections (id, name, is_default, context_aware) VALUES ($1,$2,false,false) ON CONFLICT (id) DO NOTHING`,
      [collectionId, `v8-scale-eval-${collectionId}`],
    );
    const embedder = createOpenAIEmbedder();
    const global = createGlobalRetriever({ pool, embedder });
    const vector = createVectorRetriever({ pool, embedder });

    const retrieve: V8RetrieveFn = async (question, strategy) => {
      const sub = strategy === 'global' ? global : vector;
      const chunks = await sub.retrieve(RetrieveParamsSchema.parse({ query: question }));
      return chunks.map((c): V8Retrieved => {
        const communityId = c.metadata?.['community_id'];
        return typeof communityId === 'string'
          ? { chunk_id: c.id, metadata: { community_id: communityId } }
          : { chunk_id: c.id };
      });
    };

    const report = await runV8ScaleEval({
      retrieve,
      factoidDataset,
      globalDataset,
      ingest: () => ingestV8Corpus({ pool, embedder, collectionId }),
    });

    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.cost.elapsed_ms > BUDGET_ELAPSED_MS) {
      process.stderr.write(`WARN budget: elapsed ${report.cost.elapsed_ms}ms > ${BUDGET_ELAPSED_MS}ms (EC-2)\n`);
    }
    if (report.cost.usd > BUDGET_USD) {
      process.stderr.write(`WARN budget: usd $${report.cost.usd} > $${BUDGET_USD} (EC-2)\n`);
    }
  } finally {
    await pool.end();
  }
}

// Guarded: only runs when invoked as a script, never on import (tests import the core).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
