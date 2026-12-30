/** `POST /v1/search` over a real Postgres: names and text, every collection, one workspace. */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createTestApp } from './_helpers/auth.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

import type { FoundDocument } from '../../src/server/store/workspace-search.js';

const OTHER_WORKSPACE = 'ws_search_other';

async function addDocument(
  doc: { id: string; collection: string; name: string; text?: string[]; type?: string; workspace?: string },
): Promise<void> {
  const pool = await getPool();
  const workspace = doc.workspace ?? 'default';
  await pool.query(`INSERT INTO collections (id, name, workspace_id) VALUES ($1, $1, $2) ON CONFLICT DO NOTHING`, [
    doc.collection,
    workspace,
  ]);
  await pool.query(
    `INSERT INTO documents (id, collection_id, workspace_id, name, status, source_type, sha256_hash)
     VALUES ($1, $2, $3, $4, 'ready', $5, $1)`,
    [doc.id, doc.collection, workspace, doc.name, doc.type ?? 'raw'],
  );
  for (const [index, text] of (doc.text ?? []).entries()) {
    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text) VALUES ($1, $2, $3, $4, $5, $6)`,
      [`${doc.id}_${index}`, doc.id, doc.collection, workspace, index, text],
    );
  }
}

async function search(body: object): Promise<{ items: FoundDocument[]; has_more: boolean }> {
  const res = await createTestApp({ pool: await getPool() }).request('/v1/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { items: FoundDocument[]; has_more: boolean };
}

const ids = (found: { items: FoundDocument[] }): string[] => found.items.map((item) => item.id);

describeIntegration('POST /v1/search', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('finds a document in the last of thirty collections, by name and by text', async () => {
    for (let i = 0; i < 30; i++) {
      await addDocument({ id: `doc_${i}`, collection: `col_${i}`, name: `note-${i}.md`, text: ['nothing here'] });
    }
    await addDocument({ id: 'named', collection: 'col_29', name: 'refund-rules.pdf', text: ['money'] });
    await addDocument({ id: 'written', collection: 'col_28', name: 'plan.md', type: 'wiki', text: ['intro', 'A refund takes ten days.'] });

    expect(await search({ query: 'refund' })).toEqual({
      has_more: false,
      items: [
        { id: 'named', name: 'refund-rules.pdf', collection_id: 'col_29', source_type: 'raw', verification: 'unverified', passage: null },
        {
          id: 'written',
          name: 'plan.md',
          collection_id: 'col_28',
          source_type: 'wiki',
          verification: 'unverified',
          passage: { id: 'written_1', text: 'A refund takes ten days.' },
        },
      ],
    });
  });

  it('finds Portuguese and Spanish text, with or without accents, and asks for every word (#359)', async () => {
    await addDocument({ id: 'pt', collection: 'c', name: 'a.md', text: ['As configurações do servidor de férias'] });
    await addDocument({ id: 'es', collection: 'c', name: 'b.md', text: ['La política de vacaciones cambia en enero'] });

    expect(ids(await search({ query: 'configuração do servidor' }))).toEqual(['pt']);
    expect(ids(await search({ query: 'ferias' }))).toEqual(['pt']);
    expect(ids(await search({ query: 'politica vacacion' }))).toEqual(['es']);
    expect(ids(await search({ query: 'servidor vacaciones' }))).toEqual([]);
  });

  it('lists a document once, with its best passage, and not again when its name has the words', async () => {
    await addDocument({ id: 'both', collection: 'c', name: 'refund.md', text: ['refund', 'refund'] });
    await addDocument({ id: 'text', collection: 'c', name: 'a.md', text: ['one refund among many other words', 'refund refund refund'] });

    const found = await search({ query: 'refund' });
    expect(ids(found)).toEqual(['both', 'text']);
    expect(found.items[1]?.passage?.id).toBe('text_1');
  });

  it('matches every word of a name in any order, and takes % and _ as they are', async () => {
    await addDocument({ id: 'time', collection: 'c', name: 'hr/time-off.md' });
    await addDocument({ id: 'percent', collection: 'c', name: '100%_done.md' });

    expect(ids(await search({ query: 'OFF time' }))).toEqual(['time']);
    expect(ids(await search({ query: '%' }))).toEqual(['percent']);
    expect(ids(await search({ query: '_' }))).toEqual(['percent']);
  });

  it('says when there are more than the limit', async () => {
    for (const id of ['a', 'b', 'c']) await addDocument({ id, collection: 'c', name: `${id}-plan.md` });

    expect(await search({ query: 'plan', limit: 2 })).toMatchObject({ has_more: true, items: [{ id: 'a' }, { id: 'b' }] });
    expect((await search({ query: 'plan', limit: 3 })).has_more).toBe(false);
  });

  it('finds every document when one of them has the word in thousands of passages', async () => {
    const pool = await getPool();
    await addDocument({ id: 'long', collection: 'c', name: 'manual.md' });
    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text)
       SELECT 'long_' || i, 'long', 'c', 'default', i, 'refund' FROM generate_series(1, 2500) i`,
    );
    for (const id of ['a', 'b', 'd']) await addDocument({ id, collection: 'c', name: `${id}.md`, text: ['a refund'] });

    const found = await search({ query: 'refund' });
    expect(ids(found).sort()).toEqual(['a', 'b', 'd', 'long']);
    expect((await search({ query: 'refund', limit: 3 })).has_more).toBe(true);
  });

  it('leaves out other workspaces and the markers of empty folders', async () => {
    await (await getPool()).query(`INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING`, [OTHER_WORKSPACE]);
    await addDocument({ id: 'theirs', collection: 'col_theirs', name: 'secret.md', text: ['secret'], workspace: OTHER_WORKSPACE });
    await addDocument({ id: 'marker', collection: 'c', name: 'secret/.keep', type: 'wiki', text: ['secret marker'] });

    expect(await search({ query: 'secret' })).toEqual({ items: [], has_more: false });
  });

  it('is not counted as a retrieval', async () => {
    const pool = await getPool();
    const recorded = async () => (await pool.query(`SELECT 1 FROM query_events`)).rowCount;
    const before = await recorded();
    await search({ query: 'plan' });
    expect(await recorded()).toBe(before);
  });

  it.each([{}, { query: '   ' }, { query: 'a'.repeat(257) }, { query: 'a\0b' }, { query: 'a', limit: 51 }, { query: 'a', collection_id: 'c' }])(
    'refuses %j',
    async (body) => {
      const res = await createTestApp({ pool: await getPool() }).request('/v1/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(422);
    },
  );
});
