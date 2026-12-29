// Reading around a found passage: the order, the range, and the scope of the search that found it.
import { makeId } from 'looprag-contract/_shared';
import type { ScoredChunk } from 'looprag-contract/chunk';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { neighbourPassages } from '../../../src/domain/retrievers/neighbour-passages.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const COLLECTION = makeId('col');

async function seed(workspace: string, count: number): Promise<string> {
  const pool = await getPool();
  const id = makeId('doc');
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING', [workspace]);
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $1, $2) ON CONFLICT DO NOTHING', [COLLECTION, workspace]);
  await pool.query(
    "INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type) VALUES ($1, $2, $3, 'ready', 'guide', 'raw')",
    [id, workspace, COLLECTION],
  );
  for (let index = 0; index < count; index += 1) {
    await pool.query(
      'INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [makeId('chk'), id, workspace, COLLECTION, index, `part ${index}`, { team: index % 2 === 0 ? 'even' : 'odd' }],
    );
  }
  return id;
}

const found = (document_id: string, index: number): ScoredChunk => ({ document_id, index }) as ScoredChunk;
const parts = (passages: ScoredChunk[]): string[] => passages.map((passage) => passage.text);

describeIntegration('the passages next to a found one', () => {
  setupCleanDb({ afterAll, beforeEach });

  it('are the three before it and the three after it, in the order of the document', async () => {
    const document = await seed('ws-a', 12);

    const read = await neighbourPassages(await getPool(), [found(document, 5)], { workspaceId: 'ws-a', collection: COLLECTION });

    expect(parts(read)).toEqual(['part 2', 'part 3', 'part 4', 'part 6', 'part 7', 'part 8']);
    expect(read[0]).toMatchObject({ document_id: document, document_name: 'guide' });
  });

  it('come once when two found passages share them, without the found ones', async () => {
    const document = await seed('ws-a', 6);

    const read = await neighbourPassages(await getPool(), [found(document, 1), found(document, 3)], { workspaceId: 'ws-a' });

    expect(parts(read)).toEqual(['part 0', 'part 2', 'part 4', 'part 5']);
  });

  it('stay inside the workspace, the collection and the filter of the search', async () => {
    const document = await seed('ws-b', 4);
    const read = async (scope: Parameters<typeof neighbourPassages>[2]): Promise<string[]> =>
      parts(await neighbourPassages(await getPool(), [found(document, 0)], scope));

    expect(await read({ workspaceId: 'ws-a' })).toEqual([]);
    expect(await read({ workspaceId: 'ws-b', collection: makeId('col') })).toEqual([]);
    expect(await read({ workspaceId: 'ws-b', filter: { team: { $eq: 'odd' } } })).toEqual(['part 1', 'part 3']);
  });

  it('do not come from a deleted document', async () => {
    const document = await seed('ws-a', 3);
    await (await getPool()).query('UPDATE documents SET deleted_at = now() WHERE id = $1', [document]);

    expect(await neighbourPassages(await getPool(), [found(document, 0)], { workspaceId: 'ws-a' })).toEqual([]);
  });
});
