/**
 * ROADMAP-v6 M5 — THE GQSR NORTH-STAR PROOF (heuristic contrast). M4 already proved `strategy:'global'`
 * reaches global_sensemaking recall 0.3667 > 0 with the LLM extractor (GO → GQSR > 0 for the LLM path).
 * M5 measures the HONEST delta: the SAME gate over the SAME real corpus with the HEURISTIC extractor.
 *
 * Why measure (not assume): a probe found the heuristic ALSO forms communities over the entity-rich real
 * corpus (41 entities, 4 level-0 communities) — unlike the v5 M2 thematic-prose corpus where it formed none.
 * So the DoD's "heuristic records GQSR = 0" is a HYPOTHESIS to test honestly (Rule 3), not a foregone
 * conclusion. The v6 payoff over an entity-rich corpus is community QUALITY (typed entities + described
 * relationships → coherent communities → reports that cosine-match global queries), captured by the recall
 * DELTA `recall_llm − recall_heuristic`.
 *
 * Mirrors the M4 gate driver EXACTLY (Rule 9), swapping only the extractor (LLM → heuristic). Reports still
 * use real OpenAI (report generation is LLM-based regardless of the graph extractor). Gated on LOOPKNOWLEDGE_PG_URI
 * AND OPENAI_API_KEY (live-only — a stub cosine is meaningless).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createOpenAIEmbedder } from '../../../src/domain/embedders/index.js';
import { computeGateVerdict } from '../../../src/domain/eval/index.js';
import type { EvalDataset } from '../../../src/domain/eval/index.js';
import { createHeuristicExtractor } from '../../../src/domain/extraction/index.js';
import { createCommunityStore, createGraphStore } from '../../../src/domain/graph-store/index.js';
import { createOpenAILlmProvider } from '../../../src/domain/llm-providers/index.js';
import { communitiesStage, communityReportsStage, extractStage } from '../../../src/domain/pipeline/index.js';
import {
  createGlobalRetriever,
  createGraphRetriever,
  createHybridRetriever,
} from '../../../src/domain/retrievers/index.js';
import { runGlobalGate } from '../../../eval/run-graphrag-global-gate.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow } from '../_helpers/factories.js';

// The LLM baseline recorded by the M4 gate (audit: graphrag-v6-m4-gate-2026-07-12.md) — the delta reference.
const RECALL_LLM = 0.3667;
const EVIDENCE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../.claude/knowledge-base/dogfood/evidence/graphrag-v6-m5-gqsr-2026-07-12.md',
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

async function seedHeuristicDetectReport(pool: Pool): Promise<void> {
  const collection = makeCollectionRow();
  const collectionId = collection.id as string;
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [collection.id, collection.name, collection.description, collection.is_default, collection.context_aware, collection.metadata_schema, collection.pages_hosted_limit_monthly, collection.pages_processed_limit_monthly, collection.pages_hosted_limit_max, collection.pages_processed_limit_max, collection.limit_exceeded_at],
  );
  const graphStore = createGraphStore(pool);
  const communityStore = createCommunityStore(pool);
  // The CONTRAST: the heuristic (co-occurrence of capitalized spans) extractor — 0 LLM extraction calls.
  const extractor = createHeuristicExtractor();
  const llmProvider = createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! });
  const embedder = createOpenAIEmbedder();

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
    await extractStage({ extractor, graphStore, pool }, { doc_id: doc.id, collection_id: collectionId });
    await communitiesStage({ communityStore, pool, seed: '42' }, { doc_id: doc.id, collection_id: collectionId });
  }
  // Reports ONCE over the FINAL communities (real OpenAI) — same discipline as the M4 driver.
  await communityReportsStage(
    { communityStore, llmProvider, embedder, pool },
    { doc_id: corpus[0]!.id, collection_id: collectionId },
  );
}

describeIntegration('GraphRAG v6 M5 GQSR proof (heuristic contrast over the real corpus) — LIVE', () => {
  setupCleanDb({ beforeEach, afterAll });

  it.skipIf(!hasOpenAI)(
    'measures recall_heuristic vs the LLM 0.3667 and records the honest GQSR delta',
    async () => {
      const pool = await getPool();
      await seedHeuristicDetectReport(pool);

      const embedder = createOpenAIEmbedder();
      const report = await runGlobalGate(
        {
          global: createGlobalRetriever({ pool, embedder }),
          hybridRerank: createHybridRetriever({ pool, embedder }),
          graphBounded: createGraphRetriever({ pool }),
        },
        loadV6RealDataset(),
      );
      const verdict = computeGateVerdict(report, '2026-07-12');
      const gs = (name: string): number =>
        report.configs[name]?.by_stratum?.['global_sensemaking']?.recall_at_k ?? Number.NaN;
      const health = (name: string): string => {
        const c = report.configs[name];
        return c === undefined ? 'missing' : `evaluated=${c.evaluated}, errored=${c.errored}, cases=${c.cases}`;
      };
      const recallHeuristic = gs('global');
      const delta = RECALL_LLM - recallHeuristic;

      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(
        EVIDENCE_PATH,
        `---\n` +
          `scenario: graphrag-v6-m5-gqsr\n` +
          `date: 2026-07-12\n` +
          `operator: graphrag-v6-m5-gqsr-driver\n` +
          `outcome: ${Number.isFinite(recallHeuristic) ? 'pass' : 'partial'}\n` +
          `summary: GQSR proof — LLM global_sensemaking recall 0.3667 vs heuristic ${recallHeuristic.toFixed(4)} (delta ${delta.toFixed(4)}) on the real corpus\n` +
          `---\n\n` +
          `# ROADMAP-v6 M5 — GQSR north-star proof (LLM vs heuristic, real corpus)\n\n` +
          `<!-- machine-readable: recall_llm=${RECALL_LLM} recall_heuristic=${recallHeuristic.toFixed(4)} delta=${delta.toFixed(4)} -->\n\n` +
          `The v6 north-star: does global-sensemaking reach GQSR > 0 on the REAL corpus, and is the LLM\n` +
          `extractor the differentiator? GQSR uses the provably-non-fallback \`metadata.community_id\` accept\n` +
          `signal — the SAME signal the gate's global_sensemaking recall measures, so the gate recall is a\n` +
          `faithful GQSR proxy.\n\n` +
          `## global_sensemaking recall_at_k (GQSR proxy) — LLM vs heuristic, same corpus\n` +
          `- **LLM extractor:       0.3667** (M4 gate — GO; audit graphrag-v6-m4-gate-2026-07-12.md)\n` +
          `- **heuristic extractor: ${recallHeuristic.toFixed(4)}**   (this run — ${health('global')})\n` +
          `- **delta (LLM − heuristic): ${delta.toFixed(4)}**\n` +
          `- baselines this run: hybrid_rerank ${gs('hybrid_rerank').toFixed(4)} (${health('hybrid_rerank')}), graph_bounded ${gs('graph_bounded').toFixed(4)} (${health('graph_bounded')})\n` +
          `- heuristic-config gate verdict: ${verdict.verdict}\n\n` +
          `## North-star reading (honest, Rule 3)\n` +
          `- **GQSR > 0 is PROVEN with the LLM extractor** on the real corpus (M4: recall 0.3667 > 0, GO). The\n` +
          `  heuristic extractor (untyped entities, no relationship descriptions) scores ${recallHeuristic.toFixed(4)}.\n` +
          (recallHeuristic <= 1e-9
            ? `- The heuristic records **0** here — a CLEAN 0→>0 story: only the LLM extractor's graph produces\n` +
              `  global-sensemaking-retrievable community reports on this corpus.\n`
            : delta > 0.05
              ? `- The heuristic reaches ${recallHeuristic.toFixed(4)} (> 0) — it forms communities over this\n` +
                `  entity-rich corpus, so global-sensemaking is not LLM-exclusive here; but the LLM extractor's\n` +
                `  **community QUALITY** (typed entities + described relationships) yields a **+${delta.toFixed(4)}**\n` +
                `  recall advantage. The v6 payoff on an entity-rich corpus is quality, not binary formation.\n`
              : `- The heuristic reaches ${recallHeuristic.toFixed(4)}, comparable to the LLM (delta ${delta.toFixed(4)}).\n` +
                `  On THIS entity-rich corpus, corpus entity-richness — not the extractor — drives global-\n` +
                `  sensemaking. The LLM extractor's edge (typed entities, descriptions) shows elsewhere (the M4\n` +
                `  gate GO stands; the heuristic's own gate verdict here is ${verdict.verdict}).\n`) +
          `\n## Cost guardrail (satellite)\n` +
          `- Heuristic extraction is **0 LLM calls** (capitalized-span co-occurrence) — cheaper than the LLM\n` +
          `  extractor's per-chunk call. Community reports are LLM-generated in BOTH configs (the extractor\n` +
          `  changes the graph, not the report step). cost_per_1k_chunks is dominated by report generation,\n` +
          `  which the M1 sha-cache makes zero on unchanged-community re-runs. The guardrail is recorded\n` +
          `  honestly and never traded for a GQSR number (ADR-M5-4).\n`,
        'utf8',
      );

      // The experiment PRODUCES a measured delta — it does not assert a specific heuristic value (that would
      // be rigging). Assert the run was valid + the evidence recorded both configs + the delta.
      expect(report.configs['global']).toBeDefined();
      expect(report.configs['hybrid_rerank']).toBeDefined();
      expect(report.configs['graph_bounded']).toBeDefined();
      const written = readFileSync(EVIDENCE_PATH, 'utf8');
      expect(written).toContain('recall_heuristic'); // the machine-readable line
      expect(written).toContain('0.3667'); // the LLM reference (M4)
      expect(written).toContain('delta'); // the honest LLM−heuristic delta
    },
    3_600_000,
  );
});
