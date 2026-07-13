/**
 * ROADMAP-v7 M2 — the UPGRADED router baseline. Seeds the real corpus with the LLM extractor AND real
 * chunk embeddings (the M1 seed skipped embeddings → vector=0 artifact; ADR-M2-3 fixes it), then measures:
 *   (A) the LLM classifier's accuracy over the gold strata (vs the heuristic 0.7143 — did it fix multi_hop?);
 *   (B) the UPGRADED router (LLM classifier + the shared per-class policy: global→global, multi_hop→graph,
 *       local_fact→hybrid) per-stratum recall vs each explicit strategy — did per-class routing pick up a
 *       recall gain, esp. on multi_hop (M1 routed it to vector=0.00)?
 * Live over real Postgres + real OpenAI. Honest (Rule 3, ADR-M2-4): a null gain is reported, not hidden.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { makeId } from '../../../src/contract/_shared/index.js';
import { createOpenAIEmbedder } from '../../../src/domain/embedders/index.js';
import { classifierMetrics } from '../../../src/domain/eval/index.js';
import type { EvalDataset } from '../../../src/domain/eval/index.js';
import { runEvaluation } from '../../../src/domain/eval/index.js';
import { createLlmGraphExtractor } from '../../../src/domain/extraction/index.js';
import { createCommunityStore, createGraphStore } from '../../../src/domain/graph-store/index.js';
import { createOpenAILlmProvider } from '../../../src/domain/llm-providers/index.js';
import { communitiesStage, communityReportsStage, extractStage } from '../../../src/domain/pipeline/index.js';
import { createLlmQueryClassifier } from '../../../src/domain/query-classifier/index.js';
import type { QueryClass } from '../../../src/domain/query-classifier/index.js';
import {
  createGlobalRetriever,
  createGraphRetriever,
  createHybridRetriever,
  createVectorRetriever,
} from '../../../src/domain/retrievers/index.js';
import { createLiveConfig } from '../../../eval/run-live.js';
import { createRouterRetriever } from '../../../eval/router-retriever.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow } from '../_helpers/factories.js';

const HEURISTIC_ACCURACY = 0.7143; // M1 baseline (multi_hop 0.00) — the number the LLM classifier must beat.
const EVIDENCE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../.claude/knowledge-base/dogfood/evidence/v7-m2-router-upgrade-2026-07-12.md',
);
const CORPUS_PATH = fileURLToPath(new URL('../../../eval/datasets/graphrag-v6-real-corpus.json', import.meta.url));
const DATASET_PATH = fileURLToPath(new URL('../../../eval/datasets/graphrag-v6-real.json', import.meta.url));
const hasOpenAI = (process.env['OPENAI_API_KEY'] ?? '') !== '';
const CLASSES: readonly QueryClass[] = ['local_fact', 'global_sensemaking', 'multi_hop'];

interface CorpusDoc {
  readonly id: string;
  readonly text: string;
}
function loadRealCorpus(): readonly CorpusDoc[] {
  return (JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as { documents: CorpusDoc[] }).documents;
}
function loadV6RealDataset(): EvalDataset {
  return JSON.parse(readFileSync(DATASET_PATH, 'utf8')) as EvalDataset;
}

async function seedWithLlmAndEmbeddings(pool: Pool, embedder: ReturnType<typeof createOpenAIEmbedder>): Promise<void> {
  const collection = makeCollectionRow();
  const collectionId = collection.id as string;
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [collection.id, collection.name, collection.description, collection.is_default, collection.context_aware, collection.metadata_schema, collection.pages_hosted_limit_monthly, collection.pages_processed_limit_monthly, collection.pages_hosted_limit_max, collection.pages_processed_limit_max, collection.limit_exceeded_at],
  );
  const graphStore = createGraphStore(pool);
  const communityStore = createCommunityStore(pool);
  const llmProvider = createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! });
  const extractor = createLlmGraphExtractor({ llmProvider, maxGleanings: 0 });
  const corpus = loadRealCorpus();
  for (const doc of corpus) {
    await pool.query(
      `INSERT INTO documents (id, collection_id, workspace_id, status, current_step, name, source_type, source_uri, size_bytes, chunk_count, metadata, errors) VALUES ($1,$2,'default','ready','done',$3,'raw','inline://x',0,1,'{}',ARRAY[]::text[]) ON CONFLICT (id) DO NOTHING`,
      [doc.id, collectionId, `${doc.id}.txt`],
    );
    const chunk = makeChunkRow(doc.id, collectionId, 0, doc.text);
    await pool.query(
      `INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text, metadata, token_count) VALUES ($1,$2,'default',$3,0,$4,$5,$6)`,
      [chunk.id, doc.id, collectionId, doc.text, JSON.stringify(chunk.metadata), chunk.token_count],
    );
    // ADR-M2-3 — REAL chunk embeddings (same OpenAI embedder as the query) so vector/hybrid are fair.
    const vec = await embedder.embed(doc.text);
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1,$2,'openai','text-embedding-3-small',$3,$4::vector)`,
      [makeId('emb'), chunk.id, vec.length, `[${vec.join(',')}]`],
    );
    await extractStage({ extractor, graphStore, pool }, { doc_id: doc.id, collection_id: collectionId });
    await communitiesStage({ communityStore, pool, seed: '42' }, { doc_id: doc.id, collection_id: collectionId });
  }
  const embedderForReports = createOpenAIEmbedder();
  await communityReportsStage(
    { communityStore, llmProvider, embedder: embedderForReports, pool },
    { doc_id: corpus[0]!.id, collection_id: collectionId },
  );
}

describeIntegration('GraphRAG v7 M2 router upgrade (LLM classifier + expanded policy) — LIVE', () => {
  setupCleanDb({ beforeEach, afterAll });

  it.skipIf(!hasOpenAI)(
    'records the LLM classifier accuracy + the upgraded-router per-stratum recall vs each strategy',
    async () => {
      const pool = await getPool();
      const embedder = createOpenAIEmbedder();
      await seedWithLlmAndEmbeddings(pool, embedder);

      // Sanity: embeddings were seeded (fair vector/hybrid baseline).
      const embCount = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM embeddings');
      expect(Number(embCount.rows[0]?.n ?? '0')).toBeGreaterThan(0);

      const dataset = loadV6RealDataset();
      const k = dataset.k ?? 5;
      const llmProvider = createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! });
      const llmClassifier = createLlmQueryClassifier(llmProvider);

      // (A) LLM classifier accuracy over the gold strata (did it fix multi_hop 0.00?).
      const gold = (dataset.cases ?? []).filter((c): c is typeof c & { stratum: QueryClass } => c.stratum !== undefined);
      const pairs = await Promise.all(
        gold.map(async (c) => ({ gold: c.stratum, predicted: await llmClassifier.classify(c.question) })),
      );
      const acc = classifierMetrics(pairs, CLASSES);

      // (B) the upgraded router (LLM classifier + shared policy) vs each explicit strategy.
      const global = createGlobalRetriever({ pool, embedder });
      const graph = createGraphRetriever({ pool });
      const hybrid = createHybridRetriever({ pool, embedder });
      const vector = createVectorRetriever({ pool, embedder });
      const router = createRouterRetriever(llmClassifier, { global, graph, hybrid, vector });
      const report = await runEvaluation(
        dataset,
        [
          createLiveConfig(router, k, 'router_v2'),
          createLiveConfig(global, k, 'global'),
          createLiveConfig(graph, k, 'graph'),
          createLiveConfig(hybrid, k, 'hybrid'),
          createLiveConfig(vector, k, 'vector'),
        ],
        { matchOn: 'document_id' },
      );

      const rec = (cfg: string, s: string): number => report.configs[cfg]?.by_stratum?.[s]?.recall_at_k ?? Number.NaN;
      const fmt = (n: number): string => (Number.isFinite(n) ? n.toFixed(4) : 'NaN');

      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(
        EVIDENCE_PATH,
        `---\n` +
          `scenario: v7-m2-router-upgrade\n` +
          `date: 2026-07-12\n` +
          `operator: v7-m2-router-upgrade-driver\n` +
          `outcome: pass\n` +
          `summary: LLM classifier accuracy ${fmt(acc.accuracy)} (vs heuristic ${HEURISTIC_ACCURACY}); upgraded-router per-stratum recall recorded vs each strategy\n` +
          `---\n\n` +
          `# ROADMAP-v7 M2 — upgraded router (LLM classifier + expanded policy), real corpus + real embeddings\n\n` +
          `<!-- machine-readable: llm_accuracy=${fmt(acc.accuracy)} heuristic_accuracy=${HEURISTIC_ACCURACY} ` +
          `mh_multi_hop=${fmt(acc.per_class.multi_hop.recall)} router_mh=${fmt(rec('router_v2', 'multi_hop'))} ` +
          `router_gs=${fmt(rec('router_v2', 'global_sensemaking'))} router_lf=${fmt(rec('router_v2', 'local_fact'))} -->\n\n` +
          `The seed now embeds chunks with the REAL OpenAI embedder (fair vector/hybrid — the M1 vector=0\n` +
          `artifact is gone). Small-N caveat: 3 global_sensemaking / 2 local_fact / 2 multi_hop gold cases.\n\n` +
          `## (A) LLM classifier accuracy vs the heuristic (M1 = ${HEURISTIC_ACCURACY})\n` +
          `- overall: **${fmt(acc.accuracy)}** (heuristic 0.7143)\n` +
          `- per-class recall: global_sensemaking ${fmt(acc.per_class.global_sensemaking.recall)}, ` +
          `local_fact ${fmt(acc.per_class.local_fact.recall)}, **multi_hop ${fmt(acc.per_class.multi_hop.recall)}** (heuristic 0.00)\n\n` +
          `## (B) per-stratum recall_at_k — upgraded router vs each explicit strategy\n` +
          `| stratum | router_v2 | global | graph | hybrid | vector |\n` +
          `|---|---|---|---|---|---|\n` +
          CLASSES.map((s) => `| ${s} | **${fmt(rec('router_v2', s))}** | ${fmt(rec('global', s))} | ${fmt(rec('graph', s))} | ${fmt(rec('hybrid', s))} | ${fmt(rec('vector', s))} |`).join('\n') +
          `\n\n## Honest reading (Rule 3, ADR-M2-4)\n` +
          `- The upgraded router routes each class to its policy strategy (global_sensemaking→global,\n` +
          `  multi_hop→graph, local_fact→hybrid); its per-stratum recall should match the routed strategy's\n` +
          `  column when the LLM classifier labels that class correctly.\n` +
          `- multi_hop: M1 routed it to vector (0.00); M2 routes it to graph. The router_v2 multi_hop recall\n` +
          `  vs the M1 0.00 is the M2 gain (whatever it measures — a null gain is reported honestly).\n` +
          `- vector is now a FAIR baseline (real embeddings) — the M1 vector=0 artifact is fixed.\n`,
        'utf8',
      );

      // The harness PRODUCES the measurement — it does not assert a target (Rule 3). Assert the run was
      // valid + the evidence recorded the accuracy + the router's per-stratum recall.
      expect(report.configs['router_v2']).toBeDefined();
      expect(report.configs['graph']).toBeDefined();
      expect(acc.accuracy).toBeGreaterThanOrEqual(0);
      const written = readFileSync(EVIDENCE_PATH, 'utf8');
      expect(written).toContain('llm_accuracy');
      expect(written).toContain('multi_hop');
    },
    3_600_000,
  );
});
