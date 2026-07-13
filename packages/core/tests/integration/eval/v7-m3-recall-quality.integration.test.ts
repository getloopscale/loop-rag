/**
 * ROADMAP-v7 M3 — recall quality. Re-seeds the real corpus with a RICHER extraction (an expanded
 * entity-type taxonomy + gleaning depth 1, per the ADR-M3-2 throttle adaptation) + real chunk embeddings, then measures the strategy:'global'
 * global_sensemaking recall vs the M2 default-taxonomy global (0.60) and the HYBRID CEILING (0.72). GATED
 * (ADR-M3-3): a null gain (global recall ≤ hybrid) is a valid, honestly-reported outcome — the lever is M6.
 * Small-corpus caveat (ADR-M3-4): 8 docs is where hybrid dominates; the global path's advantage needs more docs.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { makeId } from '../../../src/contract/_shared/index.js';
import { createOpenAIEmbedder } from '../../../src/domain/embedders/index.js';
import type { EvalDataset } from '../../../src/domain/eval/index.js';
import { runEvaluation } from '../../../src/domain/eval/index.js';
import { createLlmGraphExtractor, DEFAULT_ENTITY_TYPES } from '../../../src/domain/extraction/index.js';
import { createCommunityStore, createGraphStore } from '../../../src/domain/graph-store/index.js';
import { createOpenAILlmProvider } from '../../../src/domain/llm-providers/index.js';
import { communitiesStage, communityReportsStage, extractStage } from '../../../src/domain/pipeline/index.js';
import { createGlobalRetriever, createHybridRetriever } from '../../../src/domain/retrievers/index.js';
import { createLiveConfig } from '../../../eval/run-live.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow } from '../_helpers/factories.js';

const M2_GLOBAL = 0.6; // M2 default-taxonomy global_sensemaking recall.
const HYBRID_CEILING = 0.72; // M2 hybrid global_sensemaking recall — the number M3 must clear to matter.
// Expanded taxonomy: the 4 MS-GraphRAG defaults + computing-domain types (ENIAC/EDVAC=machine,
// compiler=technology, stored-program=concept, the EDVAC report=publication).
const EXPANDED_ENTITY_TYPES: readonly string[] = [...DEFAULT_ENTITY_TYPES, 'machine', 'technology', 'concept', 'publication'];
// ADR-M3-2 failure scenario (pre-planned): the local real-OpenAI throttle makes gleaning=2 impractical
// (~60 min for 8 docs × 3 calls); the plan's Failure-scenarios table authorizes gleaning=1 with the config
// recorded honestly. The EXPANDED TAXONOMY is the primary richness lever; gleaning depth is secondary.
const GLEANINGS = 1;

const EVIDENCE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../.claude/knowledge-base/dogfood/evidence/v7-m3-recall-quality-2026-07-12.md',
);
const CORPUS_PATH = fileURLToPath(new URL('../../../eval/datasets/graphrag-v6-real-corpus.json', import.meta.url));
const DATASET_PATH = fileURLToPath(new URL('../../../eval/datasets/graphrag-v6-real.json', import.meta.url));
const hasOpenAI = (process.env['OPENAI_API_KEY'] ?? '') !== '';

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

async function seedRicher(pool: Pool, embedder: ReturnType<typeof createOpenAIEmbedder>): Promise<void> {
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
  // The M3 change: an EXPANDED taxonomy (+ gleaning depth, GLEANINGS) → a richer, denser graph.
  const extractor = createLlmGraphExtractor({ llmProvider, entityTypes: EXPANDED_ENTITY_TYPES, maxGleanings: GLEANINGS });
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
    const vec = await embedder.embed(doc.text);
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1,$2,'openai','text-embedding-3-small',$3,$4::vector)`,
      [makeId('emb'), chunk.id, vec.length, `[${vec.join(',')}]`],
    );
    await extractStage({ extractor, graphStore, pool }, { doc_id: doc.id, collection_id: collectionId });
    await communitiesStage({ communityStore, pool, seed: '42' }, { doc_id: doc.id, collection_id: collectionId });
  }
  await communityReportsStage(
    { communityStore, llmProvider, embedder: createOpenAIEmbedder(), pool },
    { doc_id: corpus[0]!.id, collection_id: collectionId },
  );
}

describeIntegration('GraphRAG v7 M3 recall quality (expanded taxonomy + gleaning depth) — LIVE', () => {
  setupCleanDb({ beforeEach, afterAll });

  it.skipIf(!hasOpenAI)(
    'records the richer-extraction global recall vs the M2 global 0.60 + the hybrid ceiling 0.72',
    async () => {
      // The expanded taxonomy is a proper superset of the default.
      expect(DEFAULT_ENTITY_TYPES.every((t) => EXPANDED_ENTITY_TYPES.includes(t))).toBe(true);
      expect(EXPANDED_ENTITY_TYPES.length).toBeGreaterThan(DEFAULT_ENTITY_TYPES.length);

      const pool = await getPool();
      const embedder = createOpenAIEmbedder();
      await seedRicher(pool, embedder);

      const typed = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM graph_entities WHERE type <> 'entity'");
      const typedEntities = Number(typed.rows[0]?.n ?? '0');
      const embCount = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM embeddings');
      expect(Number(embCount.rows[0]?.n ?? '0')).toBeGreaterThan(0);
      expect(typedEntities).toBeGreaterThan(0);

      const dataset = loadV6RealDataset();
      const k = dataset.k ?? 5;
      const global = createGlobalRetriever({ pool, embedder });
      const hybrid = createHybridRetriever({ pool, embedder });
      const report = await runEvaluation(
        dataset,
        [createLiveConfig(global, k, 'global'), createLiveConfig(hybrid, k, 'hybrid')],
        { matchOn: 'document_id' },
      );
      const gs = (n: string): number => report.configs[n]?.by_stratum?.['global_sensemaking']?.recall_at_k ?? Number.NaN;
      const globalRecall = gs('global');
      const clearedHybrid = Number.isFinite(globalRecall) && globalRecall > HYBRID_CEILING + 1e-9;
      const fmt = (n: number): string => (Number.isFinite(n) ? n.toFixed(4) : 'NaN');

      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(
        EVIDENCE_PATH,
        `---\n` +
          `scenario: v7-m3-recall-quality\n` +
          `date: 2026-07-12\n` +
          `operator: v7-m3-recall-quality-driver\n` +
          `outcome: ${clearedHybrid ? 'pass' : 'partial'}\n` +
          `summary: richer-extraction (expanded ${EXPANDED_ENTITY_TYPES.length}-type taxonomy + gleanings=${GLEANINGS}) global_sensemaking recall ${fmt(globalRecall)} vs M2 global 0.60 + hybrid ceiling 0.72 — ${clearedHybrid ? 'CLEARED hybrid' : 'did NOT clear hybrid (gated, lever=M6)'}\n` +
          `---\n\n` +
          `# ROADMAP-v7 M3 — recall quality (expanded ${EXPANDED_ENTITY_TYPES.length}-type taxonomy + gleaning=${GLEANINGS}), real corpus + real embeddings\n\n` +
          `<!-- machine-readable: global_recall=${fmt(globalRecall)} m2_global=0.60 hybrid_ceiling=0.72 typed_entities=${typedEntities} gleanings=${GLEANINGS} taxonomy_size=${EXPANDED_ENTITY_TYPES.length} cleared_hybrid=${clearedHybrid} -->\n\n` +
          `Config: entityTypes=[${EXPANDED_ENTITY_TYPES.join(', ')}] (expanded from the 4 MS-GraphRAG defaults),\n` +
          `maxGleanings=${GLEANINGS}. Real chunk embeddings (fair hybrid). Small-N caveat (ADR-M3-4): 8 docs.\n\n` +
          `## global_sensemaking recall_at_k\n` +
          `- **richer-extraction global (this run): ${fmt(globalRecall)}**\n` +
          `- M2 default-taxonomy global: 0.60\n` +
          `- hybrid ceiling (M2): 0.72\n` +
          `- hybrid (this run): ${fmt(gs('hybrid'))}\n` +
          `- richer-extraction typed entities: ${typedEntities} (M2 default-taxonomy: 38)\n\n` +
          `## Honest reading (Rule 3, ADR-M3-3)\n` +
          (clearedHybrid
            ? `- The richer extraction lifted global recall to ${fmt(globalRecall)} — it **CLEARED the hybrid ceiling\n` +
              `  (0.72)**. The taxonomy/gleaning quality is a real lever on this corpus. Proceed to M4.\n`
            : `- The richer extraction global recall (${fmt(globalRecall)}) did **NOT clear the hybrid ceiling (0.72)**.\n` +
              `  On this small (8-doc) entity-rich corpus, hybrid already covers the corpus, so improving the global\n` +
              `  path's extraction quality does not overtake a strong generalist retriever. This is a valid GATED\n` +
              `  outcome (ADR-M3-3): raw extraction-recall quality is NOT the lever here — the lever is a data-driven\n` +
              `  per-collection policy (M6, which would pick hybrid for this collection). Reopen: measure again on a\n` +
              `  LARGER corpus where community reports beat chunk retrieval for corpus-level questions.\n`) +
          `- Cost: gleaning=${GLEANINGS} bounded by the extractor's ceiling; the sha-cache makes re-runs cheap.\n`,
        'utf8',
      );

      expect(report.configs['global']).toBeDefined();
      expect(globalRecall).toBeGreaterThanOrEqual(0);
      const written = readFileSync(EVIDENCE_PATH, 'utf8');
      expect(written).toContain('0.72');
      expect(written).toContain(`gleanings=${GLEANINGS}`);
      expect(written).toMatch(/cleared_hybrid=(true|false)/);
    },
    3_600_000,
  );
});
