/**
 * M11 ingest-robustness — external_id re-ingest + version bump + granular
 * webhook (ADR D1/D2/D3). Exercises the raw ingest handler end-to-end through
 * createApp with an injected fake queue + in-memory webhook repo.
 *
 * Covers:
 *  - fresh external_id → version 1
 *  - same external_id + CHANGED content → version 2, X-Reingest header,
 *    document.version_created enqueued through the signed delivery path
 *  - re-ingest of unchanged content → idempotent no-op (checkContentHash wins)
 *  - 3-axis precedence: sha256 no-op / idempotency_key replay / external_id bump
 */
import type PgBoss from 'pg-boss';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryChunksRepository } from '../../src/server/store/chunks-store.js';
import { createInMemoryDocumentsRepository } from '../../src/server/store/documents-store.js';
import { createInMemoryWebhookEndpointsRepository } from '../../src/server/store/webhook-endpoints-store.js';

/** version_created payloads that reached queue.send. */
function versionCreatedSends(queue: PgBoss): unknown[] {
  return (queue.send as ReturnType<typeof vi.fn>).mock.calls
    .map((c) => c[1] as { payload?: { event_type?: string } })
    .filter((p) => p?.payload?.event_type === 'document.version_created');
}

function makeFakeQueue(): PgBoss {
  return {
    send: vi.fn(() => Promise.resolve('mock-job-id')),
    cancel: vi.fn(() => Promise.resolve()),
  } as unknown as PgBoss;
}

interface DocBody {
  readonly id: string;
  readonly version: number;
  readonly external_id: string | null;
  readonly sha256_hash: string;
}

async function postRaw(
  app: ReturnType<typeof createApp>,
  body: Record<string, unknown>,
): Promise<Response> {
  return app.request('/v1/documents/raw', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const COL = 'col_reingest';

describe('M11 external_id re-ingest + version bump (ADR D2)', () => {
  let queue: PgBoss;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    queue = makeFakeQueue();
    const webhookEndpointsRepository = createInMemoryWebhookEndpointsRepository();
    // an active subscriber in the default workspace so version_created has a target
    await webhookEndpointsRepository.create('default', {
      name: 'sub',
      url: 'https://sub.test/hook',
      collection_pattern: null,
    });
    app = createApp({ queue, webhookEndpointsRepository });
  });

  it('fresh external_id ingests at version 1', async () => {
    const res = await postRaw(app, {
      collection_id: COL,
      name: 'doc.txt',
      content: 'first revision',
      external_id: 'ext-A',
    });
    expect(res.status).toBe(202);
    const doc = (await res.json()) as DocBody;
    expect(doc.version).toBe(1);
    expect(doc.external_id).toBe('ext-A');
  });

  it('same external_id + CHANGED content bumps to version 2 and returns X-Reingest', async () => {
    const first = (await (await postRaw(app, {
      collection_id: COL, name: 'doc.txt', content: 'first revision', external_id: 'ext-A',
    })).json()) as DocBody;
    expect(first.version).toBe(1);

    const res = await postRaw(app, {
      collection_id: COL, name: 'doc.txt', content: 'SECOND revision (changed)', external_id: 'ext-A',
    });
    // 202 Accepted — the new content is re-processed asynchronously (mirrors a
    // fresh create), distinguished from a fresh 202 by the X-Reingest header.
    expect(res.status).toBe(202);
    expect(res.headers.get('X-Reingest')).toBe('version-bumped');
    const bumped = (await res.json()) as DocBody;
    expect(bumped.version).toBe(2);
    expect(bumped.id).toBe(first.id); // updated in place, not a new doc
    expect(bumped.sha256_hash).not.toBe(first.sha256_hash);
  });

  it('re-ingest of unchanged content is an idempotent no-op (sha256 axis wins)', async () => {
    await postRaw(app, {
      collection_id: COL, name: 'doc.txt', content: 'stable content', external_id: 'ext-A',
    });
    const res = await postRaw(app, {
      collection_id: COL, name: 'doc.txt', content: 'stable content', external_id: 'ext-A',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Idempotent')).toBe('cached');
    const doc = (await res.json()) as DocBody;
    expect(doc.version).toBe(1); // never bumped on identical content
    expect(versionCreatedSends(queue)).toHaveLength(0); // no false-positive emission
  });

  it('emits document.version_created through the signed delivery path on a bump', async () => {
    await postRaw(app, {
      collection_id: COL, name: 'doc.txt', content: 'v1', external_id: 'ext-A',
    });
    (queue.send as ReturnType<typeof vi.fn>).mockClear();

    await postRaw(app, {
      collection_id: COL, name: 'doc.txt', content: 'v2 changed', external_id: 'ext-A',
    });

    // the version_created delivery went through enqueueWebhookDelivery → queue.send
    const sends = (queue.send as ReturnType<typeof vi.fn>).mock.calls;
    const payloads = sends.map((c) => c[1] as { payload?: { event_type?: string; data?: { version?: number } } });
    const versionCreated = payloads.find((p) => p?.payload?.event_type === 'document.version_created');
    expect(versionCreated).toBeDefined();
    expect(versionCreated?.payload?.data?.version).toBe(2);
  });

  it('3-axis precedence: idempotency_key replay returns existing WITHOUT a version bump', async () => {
    const first = (await (await postRaw(app, {
      collection_id: COL, name: 'doc.txt', content: 'body-1', external_id: 'ext-A', idempotency_key: 'idem-1',
    })).json()) as DocBody;

    // same idempotency_key, DIFFERENT content + same external_id → replay wins (no bump)
    const res = await postRaw(app, {
      collection_id: COL, name: 'doc.txt', content: 'body-2-different', external_id: 'ext-A', idempotency_key: 'idem-1',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Idempotent')).toBe('cached-via-idempotency-key');
    const doc = (await res.json()) as DocBody;
    expect(doc.id).toBe(first.id);
    expect(doc.version).toBe(1);
    expect(versionCreatedSends(queue)).toHaveLength(0); // replay never emits a bump
  });

  it('refuses a re-ingest of a document being deleted (409, no resurrection)', async () => {
    // seed a doc via an injected repo, then force it into the `deleting` state
    const documentsRepository = createInMemoryDocumentsRepository();
    const seeded = await documentsRepository.create('default', {
      collection_id: COL, name: 'doc.txt', source_type: 'raw', source_uri: null,
      sha256_hash: 'seed-hash', external_id: 'ext-D',
    });
    await documentsRepository.update('default', seeded.id, { status: 'deleting' });
    const guardedApp = createApp({ queue: makeFakeQueue(), documentsRepository });

    const res = await postRaw(guardedApp, {
      collection_id: COL, name: 'doc.txt', content: 'new content while deleting', external_id: 'ext-D',
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('document_deleting');
    // the doc stays in `deleting`, not resurrected to pending
    const after = await documentsRepository.get('default', seeded.id);
    expect(after?.status).toBe('deleting');
  });

  it('purges stale chunks on a version bump (regression guard for the retrieval-correctness fix)', async () => {
    // BLOCKER M11-DOM-01 regression guard: if the deleteByDocumentId call is ever
    // removed, this spy assertion fails — old-content vectors would otherwise
    // survive the re-ingest (embedding upsert is ON CONFLICT DO NOTHING).
    const chunksRepository = createInMemoryChunksRepository();
    const deleteSpy = vi.spyOn(chunksRepository, 'deleteByDocumentId');
    const chunkApp = createApp({ queue: makeFakeQueue(), chunksRepository });

    const first = (await (await postRaw(chunkApp, {
      collection_id: COL, name: 'd.txt', content: 'v1', external_id: 'ext-C',
    })).json()) as DocBody;

    // a no-op re-ingest must NOT purge chunks
    await postRaw(chunkApp, { collection_id: COL, name: 'd.txt', content: 'v1', external_id: 'ext-C' });
    expect(deleteSpy).not.toHaveBeenCalled();

    // a content-changing re-ingest MUST purge the old chunks before re-processing
    await postRaw(chunkApp, { collection_id: COL, name: 'd.txt', content: 'v2 changed', external_id: 'ext-C' });
    expect(deleteSpy).toHaveBeenCalledWith('default', first.id);
  });

  it('fails-closed on the external_id race-recovery path for a deleting doc too', async () => {
    // A repo whose create() throws the external_id unique-violation (simulating a
    // concurrent first-time ingest) whose winner is already `deleting`. The
    // race-recovery branch must ALSO refuse (409), not resurrect.
    const documentsRepository = createInMemoryDocumentsRepository();
    const seeded = await documentsRepository.create('default', {
      collection_id: COL, name: 'd.txt', source_type: 'raw', source_uri: null,
      sha256_hash: 'race-hash', external_id: 'ext-R',
    });
    await documentsRepository.update('default', seeded.id, { status: 'deleting' });
    const deletingWinner = await documentsRepository.get('default', seeded.id);
    // Force the RACE path: checkExternalId misses on the pre-INSERT lookup (as if
    // the concurrent row was not yet visible), create() then raises 23505 on the
    // external_id index, and the race re-query surfaces the (deleting) winner.
    vi.spyOn(documentsRepository, 'checkExternalId')
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue(deletingWinner);
    const uniqueErr = Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint: 'documents_collection_external_id_unique',
    });
    vi.spyOn(documentsRepository, 'create').mockRejectedValueOnce(uniqueErr);
    const raceApp = createApp({ queue: makeFakeQueue(), documentsRepository });

    const res = await postRaw(raceApp, {
      collection_id: COL, name: 'd.txt', content: 'new content', external_id: 'ext-R',
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('document_deleting');
    expect((await documentsRepository.get('default', seeded.id))?.status).toBe('deleting');
  });
});
