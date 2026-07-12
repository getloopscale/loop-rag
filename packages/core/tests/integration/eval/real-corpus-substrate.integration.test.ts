/**
 * ROADMAP-v6 M3 (T1.1) — the real-corpus SUBSTRATE proof. Ingests the real entity-rich corpus
 * (graphrag-v6-real-corpus.json) with the LLM extractor (M0-M2) + builds communities (v5 M0) +
 * reports (v5 M1) over REAL Postgres + REAL OpenAI, then runs a `strategy:'global'` retrieval and
 * asserts it returns a `metadata.community_id`-tagged community report — proving the real corpus is a
 * valid measurement substrate (communities FORM from real recurring entities, unlike the degenerate
 * v5 stage-1 corpus). This is the honest M3 evidence; M4's gate driver reuses this pipeline to compute
 * the GO/NO-GO verdict over the full stratified dataset.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createOpenAIEmbedder } from '../../../src/domain/embedders/index.js';
import { createLlmGraphExtractor } from '../../../src/domain/extraction/index.js';
import { createCommunityStore, createGraphStore } from '../../../src/domain/graph-store/index.js';
import { createOpenAILlmProvider } from '../../../src/domain/llm-providers/index.js';
import { communitiesStage, communityReportsStage, extractStage } from '../../../src/domain/pipeline/index.js';
import { createGlobalRetriever } from '../../../src/domain/retrievers/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { makeChunkRow, makeCollectionRow } from '../_helpers/factories.js';

const corpusPath = fileURLToPath(new URL('../../../eval/datasets/graphrag-v6-real-corpus.json', import.meta.url));
// A 4-document SUBSET of the canonical corpus keeps the serial real-OpenAI cost within a CI budget
// while preserving the recurring-entity property (Turing in docs 1-2; von Neumann + ENIAC in docs 3-4)
// that lets a community form — enough to prove the substrate. M4's gate uses the full 8-doc corpus.
const CORPUS = (JSON.parse(readFileSync(corpusPath, 'utf8')) as { documents: { id: string; text: string }[] }).documents.slice(0, 4);

const hasDb = Boolean(process.env['LOOPKNOWLEDGE_PG_URI']);
const hasOpenAI = Boolean(process.env['OPENAI_API_KEY']);
const describeLive = describe.skipIf(!hasDb || !hasOpenAI);

async function ingestRealCorpus(pool: Pool): Promise<string> {
  const collection = makeCollectionRow();
  const collectionId = collection.id as string;
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [collection.id, collection.name, collection.description, collection.is_default, collection.context_aware, collection.metadata_schema, collection.pages_hosted_limit_monthly, collection.pages_processed_limit_monthly, collection.pages_hosted_limit_max, collection.pages_processed_limit_max, collection.limit_exceeded_at],
  );
  const graphStore = createGraphStore(pool);
  const communityStore = createCommunityStore(pool);
  // Single-pass (maxGleanings=0) keeps the serial real-OpenAI cost bounded for CI; communities form
  // from single-pass extraction of this entity-rich real prose. Gleaning is proven separately (M2).
  const extractor = createLlmGraphExtractor({ llmProvider: createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! }), maxGleanings: 0 });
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
  }
  // Detect communities + generate reports over the WHOLE collection (uses any doc to resolve scope).
  await communitiesStage({ communityStore, pool, seed: '42' }, { doc_id: CORPUS[0]!.id, collection_id: collectionId });
  await communityReportsStage({ communityStore, llmProvider, embedder, pool }, { doc_id: CORPUS[0]!.id, collection_id: collectionId });
  return collectionId;
}

describeLive('ROADMAP-v6 M3 — real corpus forms communities (substrate proof)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_real_corpus_global_retrieval_returns_community_report', async () => {
    const pool = await getPool();
    const collectionId = await ingestRealCorpus(pool);

    // The real corpus must FORM communities (unlike the degenerate v5 corpus).
    const com = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM graph_communities WHERE collection_id = $1', [collectionId]);
    expect(Number(com.rows[0]?.n ?? '0')).toBeGreaterThanOrEqual(1);

    // A strategy:'global' retrieval returns a community-report chunk (provably-non-fallback):
    // the global retriever tags every report chunk with metadata.community_id.
    const global = createGlobalRetriever({ pool, embedder: createOpenAIEmbedder() });
    const results = await global.retrieve({
      query: 'What are the overarching themes connecting the early pioneers of computing?',
      collection_id: collectionId,
      top_k: 5,
    });
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results.some((r) => typeof (r.metadata as { community_id?: unknown } | undefined)?.community_id === 'string')).toBe(true);
  }, 300_000);
});
