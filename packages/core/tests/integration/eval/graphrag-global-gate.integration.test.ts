/**
 * ROADMAP-v5.md M2 (plan T3.1, ADR D6) — THE LIVE GATE. Seeds the stratified corpus, runs the
 * REAL M0 (extract + detect communities) + M1 (LLM community reports + embeddings) pipeline, builds
 * the three comparison retrievers with REAL embeddings, scores them over the stratified dataset, and
 * writes the GO/NO-GO verdict audit. Gated on LOOPKNOWLEDGE_PG_URI AND OPENAI_API_KEY — a stub-embedder
 * cannot produce a trustworthy semantic verdict (hash cosine is meaningless), so this is the ONLY
 * honest gate. NO-GO is a valid, documented completion (GraphRAG often loses outside relational
 * queries — arXiv:2506.05690).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createOpenAIEmbedder } from '../../../src/domain/embedders/index.js';
import { computeGateVerdict } from '../../../src/domain/eval/index.js';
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
import { CORPUS } from './graphrag-corpus.js';

const AUDIT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../.claude/knowledge-base/audits/graphrag-v5-m2-gate-2026-07-12.txt',
);
const hasOpenAI = (process.env['OPENAI_API_KEY'] ?? '') !== '';

async function seedExtractDetectReport(pool: Pool): Promise<void> {
  const collection = makeCollectionRow();
  const collectionId = collection.id as string;
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [collection.id, collection.name, collection.description, collection.is_default, collection.context_aware, collection.metadata_schema, collection.pages_hosted_limit_monthly, collection.pages_processed_limit_monthly, collection.pages_hosted_limit_max, collection.pages_processed_limit_max, collection.limit_exceeded_at],
  );
  const graphStore = createGraphStore(pool);
  const communityStore = createCommunityStore(pool);
  const extractor = createHeuristicExtractor();
  const llmProvider = createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! });
  const embedder = createOpenAIEmbedder();

  for (const doc of CORPUS) {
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
    // M0 detection (deterministic) + M1 reports (REAL OpenAI) per document, as ingest would.
    await communitiesStage({ communityStore, pool, seed: '42' }, { doc_id: doc.id, collection_id: collectionId });
    await communityReportsStage(
      { communityStore, llmProvider, embedder, pool },
      { doc_id: doc.id, collection_id: collectionId },
    );
  }
}

describeIntegration('GraphRAG v5 M2 gate (strategy:global) — LIVE', () => {
  setupCleanDb({ beforeEach, afterAll });

  it.skipIf(!hasOpenAI)(
    'scores global vs {hybrid, graph-bounded} on global_sensemaking and writes the GO/NO-GO verdict',
    async () => {
      const pool = await getPool();
      await seedExtractDetectReport(pool);

      const embedder = createOpenAIEmbedder();
      const report = await runGlobalGate({
        global: createGlobalRetriever({ pool, embedder }),
        // rerank is not implemented in this codebase (vector throws on rerank=true), so the
        // hybrid comparison runs without a reranker — documented in the audit.
        hybridRerank: createHybridRetriever({ pool, embedder }),
        graphBounded: createGraphRetriever({ pool }),
      });

      const verdict = computeGateVerdict(report, '2026-07-12');
      mkdirSync(dirname(AUDIT_PATH), { recursive: true });
      writeFileSync(
        AUDIT_PATH,
        `${verdict.report}\nNote: 'hybrid_rerank' config ran WITHOUT a reranker (rerank not implemented in this codebase).\n` +
          `strategy:'global' is opt-in + fail-closes to vector; on NO-GO the code is retained, flag off (default).\n`,
        'utf8',
      );

      // The gate's job is to PRODUCE an evidence-backed verdict, not to force a GO. Assert a
      // valid verdict was computed + recorded (GO or NO-GO are both valid completions).
      expect(['GO', 'NO-GO']).toContain(verdict.verdict);
      expect(report.configs['global']).toBeDefined();
      expect(report.configs['hybrid_rerank']).toBeDefined();
      expect(report.configs['graph_bounded']).toBeDefined();
    },
    120_000,
  );
});
