/**
 * M11 T3.2 — scope×verb matrix (CWE-441 data half, observable proof).
 *
 * A stub AuthVerifier maps test keys → Principals with specific scopes/role.
 * Asserts: read→403 on write/delete; write→200 write / 403 delete; platform-admin
 * →403 on EVERY data verb (least privilege); member-role data key →403 on every
 * admin surface; retrievals/answers are `rag:read` (verb-by-semantics); the
 * previously-ungated webhook_endpoints now enforce per-verb.
 */
import { createStubEmbedder } from '@usetheo/rag/embedders';
import type { Pipeline } from '@usetheo/rag/pipeline';
import type { Retriever } from '@usetheo/rag/retrievers';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import type { AuthVerifier, Principal } from '../../src/server/auth/auth-verifier.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

const WS = 'default';
const K_READ = 'k-read';
const K_WRITE = 'k-write';
const K_DELETE = 'k-delete';
const K_PLATFORM = 'k-platform';
const K_DATA_MEMBER = 'k-data-member'; // full data scopes, role member

const principals: Record<string, Principal> = {
  [K_READ]: { workspaceId: WS, userId: 'u', role: 'member', scopes: ['rag:read'] },
  [K_WRITE]: { workspaceId: WS, userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] },
  [K_DELETE]: { workspaceId: WS, userId: 'u', role: 'member', scopes: ['rag:delete'] },
  [K_PLATFORM]: { workspaceId: WS, userId: 'u', role: 'member', scopes: ['rag:platform-admin'] },
  [K_DATA_MEMBER]: { workspaceId: WS, userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write', 'rag:delete'] },
};

const verifier: AuthVerifier = {
  resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null),
  verify: (t) => Promise.resolve(t in principals),
};

function bearer(key: string): { Authorization: string } {
  return { Authorization: `Bearer ${key}` };
}

let app: ReturnType<typeof createApp>;
let cid: string;

beforeEach(async () => {
  const collectionsRepository = createInMemoryCollectionsRepository();
  cid = (await collectionsRepository.create(WS, { name: 'seed', metadata: {} })).id;
  app = createApp({
    authVerifier: verifier,
    collectionsRepository,
    retriever: { retrieve: vi.fn(() => Promise.resolve([])) } as Retriever,
    embedder: createStubEmbedder({ dimensions: 1536 }),
    pipeline: { run: vi.fn(() => Promise.resolve({ answer: '', citations: [] })) } as unknown as Pipeline,
  });
});

async function req(method: string, path: string, key: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method, headers: { ...bearer(key), 'content-type': 'application/json' } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return app.request(path, init);
}

describe('scope×verb matrix — collections (M11 T3.2)', () => {
  it('read key: 200 on GET, 403 INSUFFICIENT_SCOPE on POST and DELETE', async () => {
    expect((await req('GET', '/v1/collections', K_READ)).status).toBe(200);

    const post = await req('POST', '/v1/collections', K_READ, { name: 'x' });
    expect(post.status).toBe(403);
    expect(((await post.json()) as { code: string }).code).toBe('INSUFFICIENT_SCOPE');

    expect((await req('DELETE', `/v1/collections/${cid}`, K_READ)).status).toBe(403);
  });

  it('write key: creates (201) but 403 on DELETE (no delete scope)', async () => {
    expect((await req('POST', '/v1/collections', K_WRITE, { name: 'x' })).status).toBe(201);
    expect((await req('DELETE', `/v1/collections/${cid}`, K_WRITE)).status).toBe(403);
  });

  it('delete key: DELETE is not scope-denied (guard passes)', async () => {
    expect((await req('DELETE', `/v1/collections/${cid}`, K_DELETE)).status).not.toBe(403);
  });

  it('platform-admin key: 403 on EVERY data verb (least privilege, NIST AC-6)', async () => {
    expect((await req('GET', '/v1/collections', K_PLATFORM)).status).toBe(403);
    expect((await req('POST', '/v1/collections', K_PLATFORM, { name: 'x' })).status).toBe(403);
    expect((await req('DELETE', `/v1/collections/${cid}`, K_PLATFORM)).status).toBe(403);
  });
});

describe('scope×verb matrix — read-semantics + webhooks (M11 T3.2)', () => {
  it('read key: retrievals + answers are rag:read (not scope-denied)', async () => {
    const r = await req('POST', '/v1/retrievals', K_READ, { query: 'q', collection_id: cid, strategy: 'vector', top_k: 3 });
    expect(r.status, 'retrievals must not 403 for a read key').not.toBe(403);
    const a = await req('POST', '/v1/answers', K_READ, { question: 'q', collection_id: cid });
    expect(a.status, 'answers must not 403 for a read key').not.toBe(403);
  });

  it('webhook_endpoints (previously ungated): read key 200 on GET, 403 on POST', async () => {
    expect((await req('GET', '/v1/webhook_endpoints', K_READ)).status).toBe(200);
    const post = await req('POST', '/v1/webhook_endpoints', K_READ, { url: 'https://x.test/hook', events: ['collection.created'] });
    expect(post.status).toBe(403);
    expect(((await post.json()) as { code: string }).code).toBe('INSUFFICIENT_SCOPE');
  });

  // Verb-CORRECTNESS on the plan's explicitly-flagged edge routes (not just
  // guard-presence): a wrong-scope regression here would pass the completeness
  // test, so it must be asserted behaviorally.
  it('PUT /v1/documents/:id/file is rag:write — read key 403, write key not-403', async () => {
    expect((await req('PUT', '/v1/documents/doc_x/file', K_READ)).status).toBe(403);
    expect((await req('PUT', '/v1/documents/doc_x/file', K_WRITE)).status).not.toBe(403);
  });

  it('POST /v1/answers/stream is rag:read — read key not-403, and a delete-only key is 403', async () => {
    expect((await req('POST', '/v1/answers/stream', K_READ, { question: 'q', collection_id: cid })).status).not.toBe(403);
    expect((await req('POST', '/v1/answers/stream', K_DELETE, { question: 'q', collection_id: cid })).status).toBe(403);
  });

  it('DELETE routes require rag:delete — a write-only key is 403 on documents + webhook delete', async () => {
    expect((await req('DELETE', '/v1/documents/doc_x', K_WRITE)).status).toBe(403);
    expect((await req('DELETE', '/v1/webhook_endpoints/wh_x', K_WRITE)).status).toBe(403);
  });
});

describe('guard composition — admin surfaces stay requireRole (M11 T3.2, ADR D2)', () => {
  it('a member-role data key (full data scopes) is 403 on members/api_keys', async () => {
    expect((await req('GET', '/v1/members', K_DATA_MEMBER)).status).toBe(403);
    expect((await req('POST', '/v1/api_keys', K_DATA_MEMBER, { name: 'x' })).status).toBe(403);
  });

  // M17: /v1/analytics moved from the admin-role surface to a rag:read scope gate
  // (aligned with theo-memory's memory:read metrics). A member data key with rag:read
  // now reaches it — so a minted per-tenant dashboard key can read the workspace summary.
  it('a member-role data key with rag:read is 200 on /v1/analytics (M17)', async () => {
    expect((await req('GET', '/v1/analytics', K_DATA_MEMBER)).status).toBe(200);
  });
});
