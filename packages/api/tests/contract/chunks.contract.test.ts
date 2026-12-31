/**
 * R4.1.7 T2.1 — contract tests for GET /v1/documents/{id}/chunks + GET /v1/chunks/{id}.
 *
 * Plan: knowledge-base/plans/r4-api-chunks-elements-plan.md v1.0
 * Goal: ≥ 8 assertions covering both endpoints + 404 + pagination.
 */
import { describe, expect, it, beforeEach } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryChunksRepository } from '../../src/server/store/chunks-store.js';
import type { Document, DocumentsRepository } from '../../src/server/store/documents-store.js';
import type { Embedder } from 'looprag-core/embedders';

/**
 * r4-api-workspace-isolation: chunks routes gate on document ownership, so the
 * parent documents must resolve in the caller's workspace. This stub returns a
 * minimal Document (in the 'default' workspace) for the known seeded ids, and
 * undefined otherwise — exercising the 404 cross-workspace/unknown-doc path.
 */
function stubDocsRepo(knownDocIds: readonly string[]): DocumentsRepository {
  const known = new Set(knownDocIds);
  const notImpl = () => Promise.reject(new Error('not used in chunks contract'));
  return {
    get: (workspaceId: string, id: string): Promise<Document | undefined> =>
      Promise.resolve(
        workspaceId === 'default' && known.has(id)
          ? ({
              id,
              workspace_id: 'default',
              collection_id: 'col_x',
              status: 'ready',
              name: 'seed',
              source_type: 'raw',
              source_uri: null,
              sha256_hash: 'h',
              idempotency_key: null,
              external_id: null,
              version: 1,
              metadata: {},
              created_at: '2026-06-17T00:00:00.000Z',
              updated_at: '2026-06-17T00:00:00.000Z',
            } satisfies Document)
          : undefined,
      ),
    create: notImpl as DocumentsRepository['create'],
    list: notImpl as DocumentsRepository['list'],
    listPage: notImpl as DocumentsRepository['listPage'],
    count: notImpl as DocumentsRepository['count'],
    update: notImpl as DocumentsRepository['update'],
    updateIfUnchanged: notImpl as DocumentsRepository['updateIfUnchanged'],
    delete: notImpl as DocumentsRepository['delete'],
    checkContentHash: notImpl as DocumentsRepository['checkContentHash'],
    checkIdempotencyKey: notImpl as DocumentsRepository['checkIdempotencyKey'],
    deleteAtomic: notImpl as DocumentsRepository['deleteAtomic'],
    hasLiveJob: notImpl as DocumentsRepository['hasLiveJob'],
    checkExternalId: notImpl as DocumentsRepository['checkExternalId'],
    describe: notImpl as DocumentsRepository['describe'],
    updateWithVersionBump: notImpl as DocumentsRepository['updateWithVersionBump'],
  };
}

function makeChunk(id: string, docId: string, index: number, text: string) {
  return {
    id,
    document_id: docId,
    workspace_id: 'default',
    collection_id: 'col_test',
    index,
    text,
    metadata: {},
    token_count: text.split(' ').length,
    page_number: 1,
    section_title: null,
    created_at: '2026-06-10T00:00:00.000Z',
  };
}

describe('GET /v1/documents/{doc_id}/chunks (R4.1.7 T2.1)', () => {
  let repo: ReturnType<typeof createInMemoryChunksRepository>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    repo = createInMemoryChunksRepository();
    repo.seed(makeChunk('chk_a', 'doc_1', 0, 'chunk zero'));
    repo.seed(makeChunk('chk_b', 'doc_1', 1, 'chunk one'));
    repo.seed(makeChunk('chk_c', 'doc_1', 2, 'chunk two'));
    repo.seed(makeChunk('chk_d', 'doc_2', 0, 'other doc chunk'));
    app = createApp({ chunksRepository: repo, documentsRepository: stubDocsRepo(['doc_1', 'doc_2']) });
  });

  it('200 returns chunks for the specified document, sorted by index ASC', async () => {
    const res = await app.request('/v1/documents/doc_1/chunks');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { id: string; index: number; text: string }[] };
    expect(body.items).toHaveLength(3);
    expect(body.items[0]!.index).toBe(0);
    expect(body.items[1]!.index).toBe(1);
    expect(body.items[2]!.index).toBe(2);
    expect(body.items[0]!.text).toBe('chunk zero');
  });

  it('404 for unknown/cross-workspace document (r4-api-workspace-isolation ownership gate)', async () => {
    // Was "200 empty per Unresolved Q1"; workspace isolation now returns 404
    // so a caller cannot probe whether a document exists in another workspace.
    const res = await app.request('/v1/documents/doc_nonexist/chunks');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('document_not_found');
  });

  it('paginates with ?limit and returns next_cursor (EC-1: cursor = index)', async () => {
    const res1 = await app.request('/v1/documents/doc_1/chunks?limit=2');
    expect(res1.status).toBe(200);
    const page1 = (await res1.json()) as { items: { index: number }[]; next_cursor: number | null };
    expect(page1.items).toHaveLength(2);
    expect(page1.next_cursor).toBe(1); // last item's index
    const res2 = await app.request(`/v1/documents/doc_1/chunks?limit=2&cursor=${page1.next_cursor}`);
    const page2 = (await res2.json()) as { items: { index: number }[]; next_cursor: number | null };
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]!.index).toBe(2);
    expect(page2.next_cursor).toBeNull();
  });

  it('does not leak chunks from other documents', async () => {
    const res = await app.request('/v1/documents/doc_2/chunks');
    const body = (await res.json()) as { items: { id: string }[] };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.id).toBe('chk_d');
  });

  it('includes nullable fields (token_count, page_number, section_title) in response', async () => {
    const res = await app.request('/v1/documents/doc_1/chunks');
    const body = (await res.json()) as { items: { token_count: number | null; page_number: number | null; section_title: string | null }[] };
    expect(body.items[0]).toHaveProperty('token_count');
    expect(body.items[0]).toHaveProperty('page_number');
    expect(body.items[0]).toHaveProperty('section_title');
  });
});

describe('GET /v1/chunks/{id} (R4.1.7 T2.1)', () => {
  let repo: ReturnType<typeof createInMemoryChunksRepository>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    repo = createInMemoryChunksRepository();
    repo.seed(makeChunk('chk_x', 'doc_1', 0, 'target chunk'));
    app = createApp({ chunksRepository: repo, documentsRepository: stubDocsRepo(['doc_1']) });
  });

  it('200 returns the chunk by id', async () => {
    const res = await app.request('/v1/chunks/chk_x');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; text: string };
    expect(body.id).toBe('chk_x');
    expect(body.text).toBe('target chunk');
  });

  it('404 for unknown chunk id', async () => {
    const res = await app.request('/v1/chunks/chk_nonexist');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; id: string };
    expect(body.error).toBe('chunk_not_found');
    expect(body.id).toBe('chk_nonexist');
  });
});


/**
 * chunk-editor — PATCH /v1/chunks/{id} regression lock. The mutation is deployed +
 * LIVE-proven (the pgvector embedding changed end-to-end); this pins the 200/400/404
 * contract so the edit + re-embed path cannot silently regress. Hermetic: injected
 * stub embedder + in-memory repo, no OpenAI, no pool.
 */
function stubEmbedder(): Embedder {
  return {
    provider: 'stub',
    model: 'stub',
    embed: (text: string) => Promise.resolve([text.length, 0.5, -0.25]),
    embedBatch: (texts: string[]) => Promise.resolve(texts.map((t) => [t.length, 0.5, -0.25])),
  };
}

describe('PATCH /v1/chunks/{id} — edit + re-embed (chunk-editor)', () => {
  let repo: ReturnType<typeof createInMemoryChunksRepository>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    repo = createInMemoryChunksRepository();
    repo.seed(makeChunk('chk_a', 'doc_1', 0, 'original chunk text'));
    app = createApp({
      chunksRepository: repo,
      documentsRepository: stubDocsRepo(['doc_1']),
      embedder: stubEmbedder(),
    });
  });

  const patch = (id: string, payload: unknown) =>
    app.request(`/v1/chunks/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

  it('200 updates the chunk text and reports reembedded=true', async () => {
    const res = await patch('chk_a', { text: 'corrected text' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { text: string; reembedded: boolean };
    expect(body.text).toBe('corrected text');
    expect(body.reembedded).toBe(true);
  });

  it('persists the edit so a subsequent GET returns the new text', async () => {
    await patch('chk_a', { text: 'persisted edit' });
    const res = await app.request('/v1/chunks/chk_a');
    const body = (await res.json()) as { text: string };
    expect(body.text).toBe('persisted edit');
  });

  it('400 empty_chunk_text when text is missing, empty, or blank', async () => {
    for (const payload of [{}, { text: '' }, { text: '   ' }]) {
      const res = await patch('chk_a', payload);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('empty_chunk_text');
    }
  });

  it('404 chunk_not_found for an unknown chunk id', async () => {
    const res = await patch('chk_missing', { text: 'x' });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('chunk_not_found');
  });
});

