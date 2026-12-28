/**
 * T1.4 unit tests for `storeStage` — pg fake assertions (SQL templates
 * + BEGIN/COMMIT/ROLLBACK + EC-3 23503 catch path).
 *
 * Plan: `r4-api-worker-pipeline-wiring` v1.1 T1.4 + EC-3 absorbed
 */
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { ChunkedFragment } from '../../chunkers/types.js';

import { storeStage } from './store-stage.js';
import type { EmbeddedDoc } from './types.js';

interface QueryCall {
  text: string;
  values?: unknown[] | undefined;
}

function makeFakeClient(opts: {
  insertResult?: unknown;
  throwOnInsert?: Error;
}): { client: PoolClient; calls: QueryCall[]; releaseCalls: number } {
  const calls: QueryCall[] = [];
  let releaseCalls = 0;
  const client = {
    query: vi.fn(async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      if (text.startsWith('INSERT INTO chunks') && opts.throwOnInsert) {
        throw opts.throwOnInsert;
      }
      if (text.startsWith('INSERT INTO chunks')) {
        return opts.insertResult ?? { rows: [{ id: 'chk_mock' }] };
      }
      return { rows: [] };
    }) as unknown as PoolClient['query'],
    release: vi.fn(() => {
      releaseCalls += 1;
    }) as unknown as PoolClient['release'],
  } as unknown as PoolClient;
  return { client, calls, releaseCalls: 0 };
}

function makePoolForClient(client: PoolClient): Pool {
  return {
    connect: vi.fn(async () => client),
  } as unknown as Pool;
}

function frag(i: number): ChunkedFragment {
  return {
    text: `t${i}`,
    meta: { sourceUri: 's', chunkIndex: i },
    tokenCount: 1,
  };
}

function embedded(n: number): EmbeddedDoc {
  return {
    fragments: Array.from({ length: n }, (_, i) => frag(i)),
    vectors: Array.from({ length: n }, () => [1, 2, 3]),
    provider: 'stub',
    model: 'stub',
  };
}

const target = { doc_id: 'doc_a', collection_id: 'col_a' } as const;

describe('storeStage', () => {
  it('emits ON CONFLICT (document_id, index) DO UPDATE SET text on chunks INSERT', async () => {
    const { client, calls } = makeFakeClient({});
    const pool = makePoolForClient(client);

    await storeStage({ pool }, embedded(1), target);

    const chunkInsert = calls.find((c) => c.text.startsWith('INSERT INTO chunks'));
    expect(chunkInsert?.text).toMatch(/ON CONFLICT \(document_id, index\) DO UPDATE SET text = EXCLUDED\.text/);
    expect(chunkInsert?.text).toMatch(/RETURNING id/);
  });

  it('replaces the vector of a passage that has one from the same model', async () => {
    const { client, calls } = makeFakeClient({});
    const pool = makePoolForClient(client);

    await storeStage({ pool }, embedded(1), target);

    const embeddingInsert = calls.find((c) =>
      c.text.startsWith('INSERT INTO passage_vectors'),
    );
    expect(embeddingInsert?.text).toMatch(/ON CONFLICT \(workspace_id, chunk_id, provider, model\) DO UPDATE SET vector/);
  });

  it('wraps inserts in BEGIN/COMMIT', async () => {
    const { client, calls } = makeFakeClient({});
    const pool = makePoolForClient(client);

    await storeStage({ pool }, embedded(1), target);

    const queryTexts = calls.map((c) => c.text.trim().split(/\s+/)[0]);
    expect(queryTexts[0]).toBe('BEGIN');
    expect(queryTexts[queryTexts.length - 1]).toBe('COMMIT');
  });

  it('ROLLBACKs on inner throw (generic error path)', async () => {
    const boom = new Error('boom');
    const { client, calls } = makeFakeClient({ throwOnInsert: boom });
    const pool = makePoolForClient(client);

    await expect(storeStage({ pool }, embedded(1), target)).rejects.toBe(boom);
    const queryTexts = calls.map((c) => c.text.trim().split(/\s+/)[0]);
    expect(queryTexts).toContain('ROLLBACK');
  });

  it('EC-3 — catches 23503 FK on documents and returns {aborted: true}', async () => {
    const fkErr = Object.assign(new Error('FK fail'), {
      code: '23503',
      constraint: 'chunks_document_id_documents_id_fk',
    });
    const { client } = makeFakeClient({ throwOnInsert: fkErr });
    const pool = makePoolForClient(client);

    const result = await storeStage({ pool }, embedded(1), target);

    expect(result.aborted).toBe(true);
    expect(result.chunk_count).toBe(0);
  });
});
