/**
 * Repository-contract tests for DocumentsRepository (T3.1) + HTTP-contract
 * tests for /v1/documents handlers (T4.2). Total 15 tests:
 *  - 6 repo-level tests (T3.1): exercise InMemoryDocumentsRepository
 *    directly against the interface.
 *  - 9 HTTP-level tests (T4.2): exercise routes via createApp + app.request,
 *    including EC-1 SSRF rejection + EC-2 race recovery + EC-3 DELETE
 *    coordination.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type PgBoss from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { resolveIngestMode } from '../../src/server/handlers/documents.js';
import type { DnsResolver } from '../../src/server/webhooks/url-safety.js';
import { sha256 } from '../../src/server/shared/sha256-hash.js';
import { createInMemoryDocumentsRepository } from '../../src/server/store/documents-store.js';
import { queueDatabase } from '../support/queue-database.js';

describe('resolveIngestMode (ROADMAP-v2 M4, EC-2)', () => {
  it('defaults undefined/empty to fast', () => {
    expect(resolveIngestMode(undefined)).toBe('fast');
    expect(resolveIngestMode('')).toBe('fast');
  });
  it('accepts fast and hi_res', () => {
    expect(resolveIngestMode('fast')).toBe('fast');
    expect(resolveIngestMode('hi_res')).toBe('hi_res');
  });
  it('rejects unknown strings, agentic_ocr, and non-string/object forms (→ null → 422)', () => {
    expect(resolveIngestMode('turbo')).toBeNull();
    expect(resolveIngestMode('agentic_ocr')).toBeNull();
    expect(resolveIngestMode({ static: 'hi_res' })).toBeNull(); // MediaModeParam object form
    expect(resolveIngestMode(42)).toBeNull();
  });
});

describe('DocumentsRepository (in-memory contract)', () => {
  it('create assigns id with doc_ prefix + status=pending + timestamps', async () => {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', {
      collection_id: 'col_test',
      name: 'sample.pdf',
      source_type: 'raw',
      sha256_hash: 'abc123',
    });
    expect(doc.id).toMatch(/^doc_/);
    expect(doc.collection_id).toBe('col_test');
    expect(doc.status).toBe('pending');
    expect(doc.name).toBe('sample.pdf');
    expect(doc.source_type).toBe('raw');
    expect(doc.source_uri).toBeNull();
    expect(doc.sha256_hash).toBe('abc123');
    expect(doc.idempotency_key).toBeNull();
    expect(doc.created_at).toBeTruthy();
    expect(doc.updated_at).toBeTruthy();
  });

  it('get returns the created document by id; unknown id returns undefined', async () => {
    const repo = createInMemoryDocumentsRepository();
    const created = await repo.create('default', {
      collection_id: 'col_x',
      name: 'a.txt',
      source_type: 'raw',
      sha256_hash: 'hash1',
    });
    const fetched = await repo.get('default', created.id);
    expect(fetched).toEqual(created);
    const missing = await repo.get('default', 'doc_nonexistent');
    expect(missing).toBeUndefined();
  });

  it('list filters by collection_id when provided; returns all when omitted', async () => {
    const repo = createInMemoryDocumentsRepository();
    const docA = await repo.create('default', {
      collection_id: 'col_a',
      name: '1',
      source_type: 'raw',
      sha256_hash: 'h1',
    });
    const docB = await repo.create('default', {
      collection_id: 'col_b',
      name: '2',
      source_type: 'raw',
      sha256_hash: 'h2',
    });
    const all = await repo.list('default');
    expect(all).toHaveLength(2);
    const onlyA = await repo.list('default', { collection_id: 'col_a' });
    expect(onlyA).toHaveLength(1);
    expect(onlyA[0]?.id).toBe(docA.id);
    const onlyB = await repo.list('default', { collection_id: 'col_b' });
    expect(onlyB[0]?.id).toBe(docB.id);
  });

  it('update applies partial changes + refreshes updated_at; unknown id returns undefined', async () => {
    const repo = createInMemoryDocumentsRepository();
    const created = await repo.create('default', {
      collection_id: 'col_y',
      name: 'orig.pdf',
      source_type: 'raw',
      sha256_hash: 'hashy',
    });
    // wait a millisecond so updated_at differs deterministically
    await new Promise<void>((r) => setTimeout(r, 2));
    const updated = await repo.update('default', created.id, { status: 'processing' });
    expect(updated?.status).toBe('processing');
    expect(updated?.name).toBe('orig.pdf'); // unchanged
    expect(updated?.updated_at).not.toBe(created.updated_at);
    const missing = await repo.update('default', 'doc_nope', { status: 'failed' });
    expect(missing).toBeUndefined();
  });

  it('delete returns true on hit, false on miss; deletes are observable', async () => {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', {
      collection_id: 'col_z',
      name: 'gone.txt',
      source_type: 'raw',
      sha256_hash: 'hz',
    });
    expect(await repo.delete('default', doc.id)).toBe(true);
    expect(await repo.get('default', doc.id)).toBeUndefined();
    expect(await repo.delete('default', doc.id)).toBe(false);
  });

  it('checkContentHash returns existing doc on match within same collection (D5 idempotency); sentinel "" never matches', async () => {
    const repo = createInMemoryDocumentsRepository();
    const original = await repo.create('default', {
      collection_id: 'col_idem',
      name: 'first.txt',
      source_type: 'raw',
      sha256_hash: 'deadbeef',
    });

    // Same collection, same hash → existing doc returned (T4.2 EC-2 race recovery uses this)
    const match = await repo.checkContentHash('default', 'col_idem', 'deadbeef');
    expect(match?.id).toBe(original.id);

    // Different collection, same hash → no match (scoped per collection per D4)
    const noMatch = await repo.checkContentHash('default', 'col_other', 'deadbeef');
    expect(noMatch).toBeUndefined();

    // Sentinel '' MUST NOT match — partial unique idx semantics (legacy R1.5 inserts)
    await repo.create('default', {
      collection_id: 'col_idem',
      name: 'legacy.txt',
      source_type: 'raw',
      sha256_hash: '',
    });
    const sentinel = await repo.checkContentHash('default', 'col_idem', '');
    expect(sentinel).toBeUndefined();
  });
});

// ---------------------------------------------------------------------
// T4.2 HTTP-level contract tests (9 tests covering 6 endpoints + ECs)
// ---------------------------------------------------------------------

function makeFakeQueue(): PgBoss {
  return {
    ...queueDatabase,
    send: vi.fn(() => Promise.resolve('mock-job-id')),
    cancel: vi.fn(() => Promise.resolve()),
  } as unknown as PgBoss;
}

/** Fake DNS resolver returning whatever the test injects. */
function fakeDns(v4: string[], v6: string[] = []): DnsResolver {
  return { resolve4: () => Promise.resolve(v4), resolve6: () => Promise.resolve(v6) };
}

interface DocumentBody {
  id: string;
  collection_id: string;
  status: string;
  name: string;
  source_type: string;
  source_uri: string | null;
  sha256_hash: string;
}

describe('POST /v1/documents/raw (T4.2)', () => {
  // F-dom-pipe-NEW-1 absorbed (re-review HIGH): empty content must be
  // rejected at the boundary BEFORE enqueue. Otherwise the worker
  // silently transitions the doc to status='ready' with 0 chunks/0
  // embeddings — the placeholder fake-ready failure mode plan Risk 7
  // exists to eliminate.
  it('F-dom-pipe-NEW-1 — POST /raw with empty content returns 422 empty_content (no enqueue)', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_test',
        name: 'empty.txt',
        content: '',
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('empty_content');
    expect(queue.send).not.toHaveBeenCalled();
  });

  // F-dom-pipe-PASS2-1 absorbed (re-review v1.5 MEDIUM): tighten the
  // empty-content check to ALSO reject whitespace-only payloads. Pins
  // the new trim().length === 0 semantics.
  it('F-dom-pipe-PASS2-1 — POST /raw with whitespace-only content returns 422 empty_content (no enqueue)', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_test',
        name: 'whitespace.txt',
        content: '   \n\t  \n',
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('empty_content');
    expect(queue.send).not.toHaveBeenCalled();
  });

  // F#15 (code review 2026-06-13): name was persisted unvalidated — a body
  // omitting `name` created a document with name=undefined, violating the
  // DocumentSchema invariant (name: z.string().min(1)). Validate at boundary.
  it('F#15 — POST /raw with missing name returns 422 invalid_name (no enqueue)', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_test', content: 'hello world' }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_name');
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('F#15 — POST /raw with blank name returns 422 invalid_name (no enqueue)', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_test', name: '   ', content: 'hello' }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_name');
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('creates document → 202 with status=pending + body shape', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_test',
        name: 'doc1.txt',
        content: 'hello world',
      }),
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as DocumentBody;
    expect(body.id).toMatch(/^doc_/);
    expect(body.status).toBe('pending');
    expect(body.collection_id).toBe('col_test');
    expect(body.source_type).toBe('raw');
    expect(body.sha256_hash).toBe(sha256('hello world'));
    expect(queue.send).toHaveBeenCalledOnce();
  });

  it('EC-2 happy: duplicate content returns 200 + X-Idempotent:cached', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const payload = JSON.stringify({
      collection_id: 'col_idem',
      name: 'dup.txt',
      content: 'same content',
    });
    const first = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(first.status).toBe(202);
    const firstBody = (await first.json()) as DocumentBody;

    const second = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(second.status).toBe(200);
    expect(second.headers.get('X-Idempotent')).toBe('cached');
    const secondBody = (await second.json()) as DocumentBody;
    expect(secondBody.id).toBe(firstBody.id);
  });

  it('FK violation: 23503 thrown by repo → 404 collection_not_found', async () => {
    const queue = makeFakeQueue();
    const pgError = Object.assign(new Error('FK violation'), {
      code: '23503',
      constraint: 'documents_collection_id_collections_id_fk',
    });
    const repo = createInMemoryDocumentsRepository();
    repo.create = vi.fn().mockRejectedValue(pgError);

    const { OpenAPIHono } = await import('@hono/zod-openapi');
    const app = new OpenAPIHono();
    const { registerDocumentsRoutes } = await import(
      '../../src/server/handlers/documents.js'
    );
    registerDocumentsRoutes(app, { repository: repo, queue });

    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_orphan',
        name: 'x.txt',
        content: 'orphan content',
      }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; id: string };
    expect(body.error).toBe('collection_not_found');
    expect(body.id).toBe('col_orphan');
  });

  it('EC-2 race: 23505 thrown by repo → re-query + 200 + X-Idempotent:cached-via-race-recovery', async () => {
    const queue = makeFakeQueue();
    // Build a fake repo whose first checkContentHash returns undefined (no race
    // yet), then create() throws a 23505, then the recovery checkContentHash
    // returns the "winner" doc.
    const winnerDoc = {
      id: 'doc_winner',
      collection_id: 'col_race',
      status: 'pending' as const,
      name: 'race.txt',
      source_type: 'raw' as const,
      source_uri: null,
      sha256_hash: sha256('race content'),
      idempotency_key: null,
      metadata: {},
      created_at: '2026-06-06T00:00:00.000Z',
      updated_at: '2026-06-06T00:00:00.000Z',
    };
    const checkSpy = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(winnerDoc);
    const pgError = Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint: 'documents_collection_sha256_unique',
    });
    const repo = createInMemoryDocumentsRepository();
    repo.checkContentHash = checkSpy;
    repo.create = vi.fn().mockRejectedValue(pgError);

    // Wire the fake repo into the handler via a hand-rolled app — since
    // createApp resolves its own repo internally, we test the handler
    // factory directly.
    const { OpenAPIHono } = await import('@hono/zod-openapi');
    const app = new OpenAPIHono();
    const { registerDocumentsRoutes } = await import(
      '../../src/server/handlers/documents.js'
    );
    registerDocumentsRoutes(app, { repository: repo, queue });

    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_race',
        name: 'race.txt',
        content: 'race content',
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Idempotent')).toBe('cached-via-race-recovery');
    const body = (await res.json()) as DocumentBody;
    expect(body.id).toBe('doc_winner');
  });
});

describe('POST mode validation + body cap (F-xval-2 / F-tests-4 / F-dom-4)', () => {
  // ROADMAP-v2 M4 — `hi_res` is now an accepted tier (was 422 pre-M4).
  it('M4: mode=hi_res → 202 (now accepted)', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_x',
        name: 'x.txt',
        content: 'hello',
        mode: 'hi_res',
      }),
    });
    expect(res.status).toBe(202);
  });

  // M4 — the resolved tier is persisted on the document metadata (D4/D5, metering).
  it('M4: mode=hi_res is persisted as metadata.ingest_mode', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_p', name: 'p.txt', content: 'hello', mode: 'hi_res' }),
    });
    expect(res.status).toBe(202);
    const doc = (await res.json()) as { metadata: Record<string, unknown> };
    expect(doc.metadata['ingest_mode']).toBe('hi_res');
  });

  it('M4: no mode defaults to metadata.ingest_mode=fast', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_d', name: 'd.txt', content: 'world' }),
    });
    expect(res.status).toBe(202);
    const doc = (await res.json()) as { metadata: Record<string, unknown> };
    expect(doc.metadata['ingest_mode']).toBe('fast');
  });

  // `agentic_ocr` remains schema-aware but rejected (YAGNI — only fast/hi_res ship).
  it('M4: mode=agentic_ocr → 422 invalid_ingest_mode', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_x',
        name: 'x.txt',
        content: 'hello',
        mode: 'agentic_ocr',
      }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_ingest_mode');
  });

  it('F-xval-2: mode=fast → 202 (default mode accepted)', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_y',
        name: 'y.txt',
        content: 'world',
        mode: 'fast',
      }),
    });
    expect(res.status).toBe(202);
  });

  it('F-dom-4: content exceeding 10MB → 413 content_too_large', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const huge = 'a'.repeat(10_485_761); // 10MB + 1 byte
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_huge',
        name: 'big.txt',
        content: huge,
      }),
    });
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('content_too_large');
  });
});

describe('POST /v1/documents/url (T4.2 EC-1 SSRF)', () => {
  it('EC-1: rejects loopback target → 422 url_unsafe', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_x',
        name: 'evil.pdf',
        url: 'http://127.0.0.1/secret',
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; reason: string };
    expect(body.error).toBe('url_unsafe');
    expect(body.reason).toBe('private_ip');
  });

  it('EC-1: rejects AWS metadata 169.254.169.254 → 422 url_unsafe', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_x',
        name: 'meta.json',
        url: 'http://169.254.169.254/latest/meta-data/',
      }),
    });
    expect(res.status).toBe(422);
  });
});

// Issue #68 — a failing upstream fetch MUST be a typed 502/413, never an
// unhandled 500. The SSRF guard passes (public IP via fakeDns); the injected
// fetcher then fails, exercising the fetch-error boundary on BOTH url routes.
describe('URL ingest — fetch failure returns a typed error, not 500 (issue #68)', () => {
  async function appWith(fetcher: (url: string) => Promise<string>, repo = createInMemoryDocumentsRepository()) {
    const { OpenAPIHono } = await import('@hono/zod-openapi');
    const app = new OpenAPIHono();
    const { registerDocumentsRoutes } = await import('../../src/server/handlers/documents.js');
    registerDocumentsRoutes(app, { repository: repo, queue: makeFakeQueue(), fetcher, dnsResolver: fakeDns(['93.184.216.34']) });
    return { app, repo };
  }
  const rejecting = (): Promise<string> => Promise.reject(new TypeError('SECRET-INNER-boom'));

  it('POST /v1/documents/url → 502 url_fetch_failed when the fetch rejects (NOT 500), opaque detail', async () => {
    const { app } = await appWith(rejecting);
    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_x', name: 'doc.txt', url: 'https://example.com/doc' }),
    });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string; detail?: string };
    expect(body.error).toBe('url_fetch_failed');
    // F2 (review): the raw inner error message is NOT leaked to the client;
    // F4 (review): the client detail is the opaque, intention-revealing string.
    expect(JSON.stringify(body)).not.toContain('SECRET-INNER-boom');
    expect(body.detail).toBe('the source URL could not be fetched');
  });

  it('POST /v1/documents/url → 502 carries upstream_status for a non-2xx upstream (ADR-2 contract)', async () => {
    const { UrlFetchError } = await import('../../src/server/handlers/documents-url-fetch.js');
    const non2xx = (): Promise<string> => Promise.reject(new UrlFetchError('upstream_status', 503, 'upstream returned 503'));
    const { app } = await appWith(non2xx);
    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_x', name: 'up.txt', url: 'https://example.com/up' }),
    });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string; upstream_status?: number };
    expect(body.error).toBe('url_fetch_failed');
    expect(body.upstream_status).toBe(503);
  });

  it('POST /v1/documents/url happy path — a resolving fetch still ingests (2xx, no regression)', async () => {
    const resolving = (): Promise<string> => Promise.resolve('the fetched page body');
    const { app } = await appWith(resolving);
    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_x', name: 'ok.txt', url: 'https://example.com/ok' }),
    });
    // success path is preserved (201 created / 202 accepted) — a fetch that
    // resolves must NOT be affected by the #68 error boundary.
    expect([201, 202]).toContain(res.status);
    expect(((await res.json()) as { id?: string }).id).toMatch(/^doc_/);
  });

  it('refuses an address with no text, and leaves the document as it was', async () => {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', { collection_id: 'col_x', name: 'd.txt', source_type: 'url', sha256_hash: 'h' });
    const before = await repo.get('default', doc.id);
    const { app } = await appWith(() => Promise.resolve(' \n'), repo);
    for (const [path, method] of [['/v1/documents/url', 'POST'], [`/v1/documents/${doc.id}/url`, 'PUT']] as const) {
      const res = await app.request(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(method === 'POST' ? { collection_id: 'col_x', name: 'e.txt' } : {}), url: 'https://example.com/empty' }),
      });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('empty_content');
    }
    expect(await repo.get('default', doc.id)).toEqual(before);
    expect(await repo.list('default')).toHaveLength(1);
  });

  it('PUT /v1/documents/:id/url → 502 url_fetch_failed when the fetch rejects (NOT 500)', async () => {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', { collection_id: 'col_x', name: 'd.txt', source_type: 'url', sha256_hash: 'h' });
    const { app } = await appWith(rejecting, repo);
    const res = await app.request(`/v1/documents/${doc.id}/url`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/doc' }),
    });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe('url_fetch_failed');
  });

  it('POST /v1/documents/url → 413 url_content_too_large when the body exceeds the cap', async () => {
    const { UrlFetchError } = await import('../../src/server/handlers/documents-url-fetch.js');
    const oversize = (): Promise<string> => Promise.reject(new UrlFetchError('too_large', undefined, 'body exceeds cap'));
    const { app } = await appWith(oversize);
    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_x', name: 'big.txt', url: 'https://example.com/big' }),
    });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toBe('url_content_too_large');
  });
});

// #104 — URL ingest is deliberately text-only (r4-api-elements D4/D6: content is
// fetched via res.text()). A binary document (PDF) fetched over URL decodes to garbage
// and would silently ingest as a title-only false-success — the SAME defect #103 closed
// on the multipart path, still open on url/PUT-url. detectPdfOcrGap cannot run here
// (it needs the raw bytes for pdfPageCount; the url path only holds the res.text()
// string). We fail-fast at the boundary instead: sniff the fetched content's magic bytes
// and reject a PDF with a typed 422 that points the caller at POST /v1/documents
// (multipart), which DOES run ocr_gap detection. The #103 fixtures are served through the
// injectable fetcher as a latin1 string — mirrors res.text(); the `%PDF-` header survives.
describe('URL ingest — a binary (PDF) URL is rejected, never silently ingested (#104)', () => {
  const PDF_AS_TEXT = (name: string): string =>
    readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))).toString('latin1');
  async function appWith(fetcher: (url: string) => Promise<string>, repo = createInMemoryDocumentsRepository()) {
    const { OpenAPIHono } = await import('@hono/zod-openapi');
    const app = new OpenAPIHono();
    const { registerDocumentsRoutes } = await import('../../src/server/handlers/documents.js');
    registerDocumentsRoutes(app, { repository: repo, queue: makeFakeQueue(), fetcher, dnsResolver: fakeDns(['93.184.216.34']) });
    return { app, repo };
  }

  it('POST /v1/documents/url → 422 binary_document_unsupported for a scanned PDF (no silent success)', async () => {
    const { app } = await appWith(() => Promise.resolve(PDF_AS_TEXT('scanned-image-only.pdf')));
    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_x', name: 'scan.pdf', url: 'https://example.com/scan.pdf' }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; detail?: string };
    expect(body.error).toBe('binary_document_unsupported');
    // fail-clear: the message points at the covered channel (multipart upload).
    expect(body.detail ?? '').toMatch(/multipart|POST \/v1\/documents/i);
  });

  it('POST /v1/documents/url → 422 for a text-layer PDF too (url is text-only, cannot extract either)', async () => {
    // Even a good text-layer PDF is garbage after res.text(); url cannot extract it.
    const { app } = await appWith(() => Promise.resolve(PDF_AS_TEXT('text-layer.pdf')));
    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_x', name: 'text.pdf', url: 'https://example.com/text.pdf' }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('binary_document_unsupported');
  });

  it('PUT /v1/documents/:id/url → 422 binary_document_unsupported (re-ingest path covered too)', async () => {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', { collection_id: 'col_x', name: 'd.txt', source_type: 'url', sha256_hash: 'h' });
    const { app } = await appWith(() => Promise.resolve(PDF_AS_TEXT('scanned-image-only.pdf')), repo);
    const res = await app.request(`/v1/documents/${doc.id}/url`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/scan.pdf' }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('binary_document_unsupported');
  });

  it('POST /v1/documents/url happy path — a text resource still ingests (no regression)', async () => {
    const { app } = await appWith(() => Promise.resolve('a normal HTML/markdown page body, all text'));
    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_x', name: 'page.txt', url: 'https://example.com/page' }),
    });
    expect([201, 202]).toContain(res.status);
  });
});

describe('GET /v1/documents (T4.2)', () => {
  it('lists documents with optional ?collection_id filter', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_a', name: 'a.txt', content: '1' }),
    });
    await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_b', name: 'b.txt', content: '2' }),
    });
    const all = await app.request('/v1/documents');
    expect(all.status).toBe(200);
    const allBody = (await all.json()) as { items: DocumentBody[] };
    expect(allBody.items).toHaveLength(2);

    const onlyA = await app.request('/v1/documents?collection_id=col_a');
    const onlyABody = (await onlyA.json()) as { items: DocumentBody[] };
    expect(onlyABody.items).toHaveLength(1);
    expect(onlyABody.items[0]?.collection_id).toBe('col_a');
  });
});

describe('GET / PATCH / DELETE /v1/documents/:id (T4.2)', () => {
  it('GET unknown id returns 404 document_not_found', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const res = await app.request('/v1/documents/doc_unknown');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; id: string };
    expect(body.error).toBe('document_not_found');
    expect(body.id).toBe('doc_unknown');
  });

  it('PATCH updates metadata + returns 200; unknown id → 404', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_p',
        name: 'p.txt',
        content: 'patch me',
      }),
    });
    const createdBody = (await created.json()) as DocumentBody;
    const patched = await app.request(`/v1/documents/${createdBody.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metadata: { tag: 'updated' } }),
    });
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as DocumentBody & {
      metadata: Record<string, unknown>;
    };
    expect(patchedBody.metadata['tag']).toBe('updated');

    const miss = await app.request('/v1/documents/doc_nope', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metadata: {} }),
    });
    expect(miss.status).toBe(404);
  });

  it('F-arch-2 / F-pipe-7: DELETE on cancellable doc calls queue.cancel BEFORE deleteAtomic', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    // Seed: POST raw → 202; enqueueIngestJob persists job_id into metadata
    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_cancel',
        name: 'cancel-target.txt',
        content: 'about to be deleted mid-flight',
      }),
    });
    const createdBody = (await created.json()) as DocumentBody;
    // Doc is pending → cancellable. DELETE must call queue.cancel.
    const del = await app.request(`/v1/documents/${createdBody.id}`, {
      method: 'DELETE',
    });
    expect(del.status).toBe(204);
    expect(queue.cancel).toHaveBeenCalledOnce();
    expect(queue.cancel).toHaveBeenCalledWith('ingest_document', 'mock-job-id');
  });

  it('F-tests-3: DELETE on ready doc SKIPS the cancel path (negative-path assertion)', async () => {
    const queue = makeFakeQueue();
    const repo = createInMemoryDocumentsRepository();
    const created = await repo.create('default', {
      collection_id: 'col_ready',
      name: 'done.txt',
      source_type: 'raw',
      sha256_hash: 'hash_ready',
    });
    await repo.update('default', created.id, { status: 'processing' });
    await repo.update('default', created.id, { status: 'ready' });

    const { OpenAPIHono } = await import('@hono/zod-openapi');
    const app = new OpenAPIHono();
    const { registerDocumentsRoutes } = await import(
      '../../src/server/handlers/documents.js'
    );
    registerDocumentsRoutes(app, { repository: repo, queue });

    const del = await app.request(`/v1/documents/${created.id}`, { method: 'DELETE' });
    expect(del.status).toBe(204);
    // Ready is NOT cancellable; queue.cancel must NOT be called
    expect(queue.cancel).not.toHaveBeenCalled();
  });

  it('F-arch-3: POST /v1/documents/:id/retry on failed doc → re-enqueues + 202', async () => {
    const queue = makeFakeQueue();
    const repo = createInMemoryDocumentsRepository();
    const created = await repo.create('default', {
      collection_id: 'col_retry',
      name: 'failed.txt',
      source_type: 'raw',
      sha256_hash: 'hash_failed',
    });
    await repo.update('default', created.id, { status: 'processing' });
    await repo.update('default', created.id, { status: 'failed' });

    const { OpenAPIHono } = await import('@hono/zod-openapi');
    const app = new OpenAPIHono();
    const { registerDocumentsRoutes } = await import(
      '../../src/server/handlers/documents.js'
    );
    registerDocumentsRoutes(app, { repository: repo, queue });

    const res = await app.request(`/v1/documents/${created.id}/retry`, { method: 'POST' });
    expect(res.status).toBe(202);
    const body = (await res.json()) as DocumentBody;
    expect(body.status).toBe('processing');
    expect(queue.send).toHaveBeenCalledOnce();
  });

  it('F-arch-3: POST /retry on non-failed doc → 422 not_retryable', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_pending_retry',
        name: 'pending.txt',
        content: 'still pending',
      }),
    });
    const createdBody = (await created.json()) as DocumentBody;
    const res = await app.request(`/v1/documents/${createdBody.id}/retry`, { method: 'POST' });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; status: string };
    expect(body.error).toBe('not_retryable');
    expect(body.status).toBe('pending');
  });

  it('EC-3 DELETE transitions cancellable doc to deleting + cascades', async () => {
    const queue = makeFakeQueue();
    const app = createApp({ queue });
    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_d',
        name: 'gone.txt',
        content: 'bye',
      }),
    });
    const createdBody = (await created.json()) as DocumentBody;

    const del = await app.request(`/v1/documents/${createdBody.id}`, {
      method: 'DELETE',
    });
    expect(del.status).toBe(204);

    const after = await app.request(`/v1/documents/${createdBody.id}`);
    expect(after.status).toBe(404);
  });
});

// Issue #70 — PUT /:id/url must NOT cancel the in-flight ingest job when the URL
// fetch fails; the cancel is a side-effect that only runs once new content is in
// hand (mirrors the #68 fetch-first-mutate-second ordering).
describe('PUT /v1/documents/:id/url — cancel only after a successful fetch (issue #70)', () => {
  // Both `pending` and `processing` are cancellable — a fetch failure must not
  // cancel the job in EITHER state (F-70-1 review).
  async function seedInFlight(status: 'pending' | 'processing'): Promise<{ repo: ReturnType<typeof createInMemoryDocumentsRepository>; id: string }> {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', { collection_id: 'col_x', name: 'd.txt', source_type: 'url', sha256_hash: 'h' });
    await repo.update('default', doc.id, { status, metadata: { job_id: 'job-abc' } });
    return { repo, id: doc.id };
  }
  async function appWith(repo: ReturnType<typeof createInMemoryDocumentsRepository>, queue: PgBoss, fetcher: (u: string) => Promise<string>) {
    const { OpenAPIHono } = await import('@hono/zod-openapi');
    const app = new OpenAPIHono();
    const { registerDocumentsRoutes } = await import('../../src/server/handlers/documents.js');
    registerDocumentsRoutes(app, { repository: repo, queue, fetcher, dnsResolver: fakeDns(['93.184.216.34']) });
    return app;
  }
  const put = (app: Awaited<ReturnType<typeof appWith>>, id: string) =>
    app.request(`/v1/documents/${id}/url`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/doc' }),
    });

  it.each(['pending', 'processing'] as const)(
    'a fetch failure returns 502 and does NOT cancel the active job (%s stays as-is)',
    async (status) => {
      const { repo, id } = await seedInFlight(status);
      const queue = makeFakeQueue();
      const app = await appWith(repo, queue, () => Promise.reject(new TypeError('boom')));
      const res = await put(app, id);
      expect(res.status).toBe(502);
      expect(queue.cancel).not.toHaveBeenCalled();
      expect((await repo.get('default', id))?.status).toBe(status);
    },
  );

  it('a successful fetch cancels the in-flight job then re-ingests (2xx)', async () => {
    const { repo, id } = await seedInFlight('processing');
    const queue = makeFakeQueue();
    const app = await appWith(repo, queue, () => Promise.resolve('fresh url content'));
    const res = await put(app, id);
    expect(res.status).toBe(202);
    expect(queue.cancel).toHaveBeenCalledOnce();
    expect(queue.cancel).toHaveBeenCalledWith('ingest_document', 'job-abc');
  });
});

// Issue #71 — a concurrent re-ingest loser (the store CAS reports `conflict`)
// gets 409 document_conflict and never enqueues; the winner still returns 202
// with exactly one enqueue. The store-level two-connection race is proven in the
// integration suite (documents-reingest-pg); here we assert the handler wiring
// on each CAS outcome.
describe('PUT /:id/raw + /:id/url — 409 on optimistic-concurrency conflict (issue #71)', () => {
  async function appWith(repo: ReturnType<typeof createInMemoryDocumentsRepository>, queue: PgBoss, fetcher: (u: string) => Promise<string>) {
    const { OpenAPIHono } = await import('@hono/zod-openapi');
    const app = new OpenAPIHono();
    const { registerDocumentsRoutes } = await import('../../src/server/handlers/documents.js');
    registerDocumentsRoutes(app, { repository: repo, queue, fetcher, dnsResolver: fakeDns(['93.184.216.34']) });
    return app;
  }
  async function seedReady(): Promise<{ repo: ReturnType<typeof createInMemoryDocumentsRepository>; id: string }> {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', { collection_id: 'col_x', name: 'd.txt', source_type: 'raw', sha256_hash: 'h' });
    // #74: drive to `ready` via the LEGAL path (pending→processing→ready) — the
    // in-memory double now enforces transitions, so a direct pending→ready seed
    // is (correctly) rejected.
    await repo.update('default', doc.id, { status: 'processing' });
    await repo.update('default', doc.id, { status: 'ready' });
    return { repo, id: doc.id };
  }

  it('PUT /:id/raw → 409 document_conflict when the CAS reports conflict, no enqueue', async () => {
    const { repo, id } = await seedReady();
    vi.spyOn(repo, 'updateIfUnchanged').mockResolvedValue({ outcome: 'conflict' });
    const queue = makeFakeQueue();
    const app = await appWith(repo, queue, () => Promise.resolve('x'));
    const res = await app.request(`/v1/documents/${id}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'new raw body' }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('document_conflict');
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('PUT /:id/url → 409 document_conflict when the CAS reports conflict (after a successful fetch), no enqueue', async () => {
    const { repo, id } = await seedReady();
    vi.spyOn(repo, 'updateIfUnchanged').mockResolvedValue({ outcome: 'conflict' });
    const queue = makeFakeQueue();
    const app = await appWith(repo, queue, () => Promise.resolve('fetched body'));
    const res = await app.request(`/v1/documents/${id}/url`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/doc' }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('document_conflict');
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('PUT /:id/raw → 404 document_not_found when the CAS reports not_found (row deleted mid-flight)', async () => {
    const { repo, id } = await seedReady();
    vi.spyOn(repo, 'updateIfUnchanged').mockResolvedValue({ outcome: 'not_found' });
    const queue = makeFakeQueue();
    const app = await appWith(repo, queue, () => Promise.resolve('x'));
    const res = await app.request(`/v1/documents/${id}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'new raw body' }),
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('document_not_found');
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('PUT /:id/raw success path — CAS reports updated → 202 with exactly one enqueue (no regression)', async () => {
    const { repo, id } = await seedReady();
    const queue = makeFakeQueue();
    const app = await appWith(repo, queue, () => Promise.resolve('x'));
    const res = await app.request(`/v1/documents/${id}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'new raw body' }),
    });
    expect(res.status).toBe(202);
    expect(queue.send).toHaveBeenCalledOnce();
  });
});

// Issue #74 — re-ingest of a non-`ready` document must end in `pending` with
// exactly one FRESH job (never stuck), and re-ingesting a `deleting` doc is a
// typed 409 (never a 500). The in-memory double now enforces transitions, so
// these contract tests are faithful to real Postgres.
describe('PUT /:id/raw + /:id/url — re-ingest of a non-ready doc: one fresh job, deleting→409 (issue #74)', () => {
  async function appWith(repo: ReturnType<typeof createInMemoryDocumentsRepository>, queue: PgBoss, fetcher: (u: string) => Promise<string>) {
    const { OpenAPIHono } = await import('@hono/zod-openapi');
    const app = new OpenAPIHono();
    const { registerDocumentsRoutes } = await import('../../src/server/handlers/documents.js');
    registerDocumentsRoutes(app, { repository: repo, queue, fetcher, dnsResolver: fakeDns(['93.184.216.34']) });
    return app;
  }
  // Seed a doc in a given non-ready state via LEGAL transitions (the faithful
  // in-memory double rejects illegal jumps).
  async function seed(status: 'pending' | 'processing' | 'failed' | 'deleting', jobId: string | null): Promise<{ repo: ReturnType<typeof createInMemoryDocumentsRepository>; id: string }> {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', { collection_id: 'col_x', name: 'd.txt', source_type: 'raw', sha256_hash: 'h' });
    const meta = jobId === null ? undefined : { job_id: jobId };
    if (status === 'pending') {
      if (meta) await repo.update('default', doc.id, { metadata: meta });
    } else if (status === 'processing') {
      await repo.update('default', doc.id, { status: 'processing', ...(meta ? { metadata: meta } : {}) });
    } else if (status === 'failed') {
      await repo.update('default', doc.id, { status: 'processing' });
      await repo.update('default', doc.id, { status: 'failed', ...(meta ? { metadata: meta } : {}) });
    } else {
      await repo.update('default', doc.id, { status: 'deleting' });
    }
    return { repo, id: doc.id };
  }

  it('PUT /:id/raw re-ingest of a `processing` doc → 202, cancels the in-flight job AND enqueues one fresh job (no stuck doc)', async () => {
    const { repo, id } = await seed('processing', 'job-old');
    const queue = makeFakeQueue();
    const app = await appWith(repo, queue, () => Promise.resolve('x'));
    const res = await app.request(`/v1/documents/${id}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'fresh content' }),
    });
    expect(res.status).toBe(202);
    expect(queue.cancel).toHaveBeenCalledWith('ingest_document', 'job-old');
    expect(queue.send).toHaveBeenCalledOnce();
    expect((await repo.get('default', id))?.status).toBe('pending');
  });

  it('PUT /:id/url re-ingest of a `pending` doc → 202, enqueues one fresh job (no stuck doc)', async () => {
    const { repo, id } = await seed('pending', 'job-q');
    const queue = makeFakeQueue();
    const app = await appWith(repo, queue, () => Promise.resolve('fetched'));
    const res = await app.request(`/v1/documents/${id}/url`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/doc' }),
    });
    expect(res.status).toBe(202);
    expect(queue.send).toHaveBeenCalledOnce();
    expect((await repo.get('default', id))?.status).toBe('pending');
  });

  it('PUT /:id/raw re-ingest of a `failed` doc → 202, one fresh job, no cancel (failed is not cancellable)', async () => {
    const { repo, id } = await seed('failed', null);
    const queue = makeFakeQueue();
    const app = await appWith(repo, queue, () => Promise.resolve('x'));
    const res = await app.request(`/v1/documents/${id}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'retry content' }),
    });
    expect(res.status).toBe(202);
    expect(queue.cancel).not.toHaveBeenCalled();
    expect(queue.send).toHaveBeenCalledOnce();
    expect((await repo.get('default', id))?.status).toBe('pending');
  });

  it('PUT /:id/raw re-ingest of a `processing` doc whose cancel FAILS → still 202 + one fresh job, doc not stranded (CONC-02)', async () => {
    const { repo, id } = await seed('processing', 'job-old');
    const queue = makeFakeQueue();
    // cancel rejects (pg-boss couldn't stop the in-flight job) — must NOT strand.
    (queue.cancel as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('cancel failed'));
    const app = await appWith(repo, queue, () => Promise.resolve('x'));
    const res = await app.request(`/v1/documents/${id}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'fresh content' }),
    });
    expect(res.status).toBe(202); // NOT a 409 document_processing / not a 500
    expect(queue.send).toHaveBeenCalledOnce(); // a fresh job WAS enqueued
    expect((await repo.get('default', id))?.status).toBe('pending'); // reset, with a fresh job
  });

  it('PUT /:id/raw re-ingest of a `deleting` doc → 409 document_deleting, no cancel, no enqueue, NO 500 (EC-1)', async () => {
    const { repo, id } = await seed('deleting', null);
    const queue = makeFakeQueue();
    const app = await appWith(repo, queue, () => Promise.resolve('x'));
    const res = await app.request(`/v1/documents/${id}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'no-op' }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('document_deleting');
    expect(queue.send).not.toHaveBeenCalled();
    expect(queue.cancel).not.toHaveBeenCalled();
  });
});
