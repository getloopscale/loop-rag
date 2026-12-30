/** The recency bias and the limit for each document, in the searches that read words (#365). */
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { RetrieveParamsSchema } from 'looprag-contract/retrieval';

import type { Embedder } from '../../../src/domain/embedders/types.js';
import { createHybridRetriever, createKeywordRetriever } from '../../../src/domain/retrievers/index.js';
import { describeIntegration, requireDbUrl } from '../_helpers/env.js';

const WS = 'ws_hybrid_options';
const COL = 'col_hybridoptions00000000000';
const NEW = 'doc_hybridnew000000000000000';
const OLD = 'doc_hybridold000000000000000';

const embedder = {
  provider: 'stub',
  model: 'stub',
  embed: () => Promise.resolve([1, ...new Array<number>(1535).fill(0)]),
} as unknown as Embedder;

const passage = (n: number): string => `chk_hybrid${String(n).padStart(18, '0')}`;

describeIntegration('the options of the search by words', () => {
  let pool: pg.Pool;
  const clean = () => pool.query('DELETE FROM collections WHERE id = $1', [COL]);

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: requireDbUrl() });
    await clean();
    await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING', [WS]);
    await pool.query('INSERT INTO collections (id, workspace_id, name) VALUES ($1, $2, $1)', [COL, WS]);
    for (const id of [NEW, OLD]) {
      await pool.query(
        `INSERT INTO documents (id, workspace_id, collection_id, name, source_type, status, metadata) VALUES ($1, $2, $3, $1, 'raw', 'ready', '{}')`,
        [id, WS, COL],
      );
    }
    // No passage has a vector, so only the search by words can find them.
    for (const [n, document] of [NEW, OLD, OLD, OLD].entries()) {
      await pool.query(
        `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text, created_at)
         VALUES ($1, $2, $3, $4, $5, 'the giraffe eats leaves', now() - $6::interval)`,
        [passage(9 - n), document, COL, WS, n, document === NEW ? '1 hour' : '400 days'],
      );
    }
  });
  afterAll(async () => {
    await clean();
    await pool.end();
  });

  const search = async (kind: 'hybrid' | 'keyword', options: object): Promise<string[]> => {
    const retriever = kind === 'hybrid' ? createHybridRetriever({ pool, embedder }) : createKeywordRetriever({ pool });
    const params = RetrieveParamsSchema.parse({ query: 'giraffe', top_k: 4, strategy: kind, collection: COL, workspaceId: WS, ...options });
    return (await retriever.retrieve(params)).map((found) => found.document_id);
  };

  it.each(['hybrid', 'keyword'] as const)('the %s search puts the recent document first', async (kind) => {
    expect((await search(kind, {}))[0]).toBe(OLD);
    expect(await search(kind, { recency_bias: true })).toEqual([NEW, OLD, OLD, OLD]);
  });

  it.each(['hybrid', 'keyword'] as const)('the %s search takes at most the given number of each document', async (kind) => {
    expect((await search(kind, { max_chunks_per_document: 1 })).sort()).toEqual([NEW, OLD]);
  });
});
