/** The same passages, in one collection and spread over three, get the same scores (#376). */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { makeId } from 'looprag-contract/_shared';
import { RetrieveParamsSchema, type RetrieveParams } from 'looprag-contract/retrieval';
import { toSql } from 'pgvector';

import type { Embedder } from '../../../src/domain/embedders/types.js';
import { createHybridRetriever } from '../../../src/domain/retrievers/hybrid-retriever.js';
import { createKeywordRetriever } from '../../../src/domain/retrievers/keyword-retriever.js';
import { neighbourPassages } from '../../../src/domain/retrievers/neighbour-passages.js';
import type { Retriever } from '../../../src/domain/retrievers/types.js';
import { createVectorRetriever } from '../../../src/domain/retrievers/vector-retriever.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';

const WORKSPACE = 'default';
const SPREAD = ['col_people', 'col_support', 'col_legal'];
const WORDS = ['refund', 'vacation', 'invoice', 'contract', 'laptop', 'travel'];
const PASSAGES = Array.from({ length: 30 }, (_, n) => `${WORDS[n % 6]!} ${WORDS[(n + 1 + Math.floor(n / 6)) % 6]!} rule number ${String(n)}`);
const embedder: Embedder = {
  provider: 'stub',
  model: 'stub',
  embed: (text) => Promise.resolve(stubEmbed(text)),
  embedBatch: (texts) => Promise.resolve(texts.map((text) => stubEmbed(text))),
};

async function addDocument(collection: string, texts: readonly string[]): Promise<void> {
  const pool = await getPool();
  const id = makeId('doc');
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $1, $2) ON CONFLICT DO NOTHING', [collection, WORKSPACE]);
  await pool.query("INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1, $2, 'ready', $1, 'raw')", [id, collection]);
  for (const [index, text] of texts.entries()) {
    const chunk = makeId('chk');
    await pool.query('INSERT INTO chunks (id, document_id, collection_id, index, text) VALUES ($1, $2, $3, $4, $5)', [chunk, id, collection, index, text]);
    await pool.query(
      `INSERT INTO passage_vectors (workspace_id, collection_id, document_id, chunk_id, provider, model, vector) VALUES ($1, $2, $3, $4, 'stub', 'stub', $5)`,
      [WORKSPACE, collection, id, chunk, toSql(stubEmbed(text))],
    );
  }
}

describeIntegration('a search over several collections', () => {
  setupCleanDb({ beforeEach, afterAll });
  beforeEach(async () => {
    await addDocument('col_one', PASSAGES);
    for (const [part, collection] of SPREAD.entries()) {
      await addDocument(collection, PASSAGES.filter((_, n) => n % 3 === part));
    }
  });

  const search = async (retriever: Retriever, strategy: RetrieveParams['strategy'], collection: string | string[] | undefined): Promise<{ text: string; score: number }[]> => {
    const found = await retriever.retrieve(
      RetrieveParamsSchema.parse({ query: 'refund for the laptop', top_k: 8, strategy, workspaceId: WORKSPACE, ...(collection === undefined ? {} : { collection }) }),
    );
    return found.map(({ text, score }) => ({ text, score }));
  };

  it.each(['vector', 'keyword', 'hybrid'] as const)('finds by %s what one collection with everything gives', async (strategy) => {
    const pool = await getPool();
    const retriever = { vector: createVectorRetriever({ pool, embedder }), keyword: createKeywordRetriever({ pool }), hybrid: createHybridRetriever({ pool, embedder }) }[strategy];
    const one = await search(retriever, strategy, 'col_one');
    expect(one.length).toBeGreaterThan(3);
    const several = await search(retriever, strategy, SPREAD);
    // Passages with the same score come in any order, so the ones at the cut can differ.
    const score = (passages: typeof one): number[] => passages.map((passage) => Number(passage.score.toFixed(6)));
    expect(score(several)).toEqual(score(one));
    const above = (passages: typeof one): string[] => passages.filter((passage) => passage.score > one.at(-1)!.score + 1e-6).map((passage) => passage.text).sort();
    expect(above(several)).toEqual(above(one));
  });

  it('gives nothing of a collection that was not asked for, also through the index', async () => {
    const pool = await getPool();
    const through = createVectorRetriever({ pool, embedder, exactScopeMax: 0 });
    const allowed = new Set(PASSAGES.filter((_, n) => n % 3 !== 2));
    for (const retriever of [createVectorRetriever({ pool, embedder }), through]) {
      const found = await search(retriever, 'vector', SPREAD.slice(0, 2));
      expect(found).toHaveLength(8);
      expect(found.every(({ text }) => allowed.has(text))).toBe(true);
    }
    expect(await search(through, 'vector', [])).toEqual([]);
  });

  it('reads around a passage inside the same collections', async () => {
    const pool = await getPool();
    const retriever = createKeywordRetriever({ pool });
    const [first] = await retriever.retrieve(RetrieveParamsSchema.parse({ query: 'refund', top_k: 1, strategy: 'keyword', collection: ['col_people'] }));
    expect(await neighbourPassages(pool, [first!], { collection: SPREAD })).not.toHaveLength(0);
    expect(await neighbourPassages(pool, [first!], { collection: ['col_legal'] })).toHaveLength(0);
  });
});
