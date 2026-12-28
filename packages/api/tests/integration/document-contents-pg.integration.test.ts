/** Where the text of a document is stored, and what the release before this one still reads (#343). */
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import type { Document } from '../../src/server/store/documents-store.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { seedWorkspaceCollection } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_contents';
/** What a careless copy changes: line ends, spaces at both ends, accents, characters outside the BMP. */
const TEXT = '\uFEFF  # Título\r\n\tação e\u0301 \u{1F9ED}\n\n"quoted" \\ back\n  ';

describeIntegration('the text of a document', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;
  let repository: ReturnType<typeof createPostgresDocumentsRepository>;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    pool = await getPool();
    repository = createPostgresDocumentsRepository(pool);
  });

  const create = (metadata: Record<string, unknown> = { raw_content: TEXT, team: 'ops' }): Promise<Document> =>
    repository.create(WS, { collection_id: COL, name: 'notes.txt', source_type: 'raw', sha256_hash: 'h1', metadata });

  const texts = async (id: string): Promise<{ version: number; content: string }[]> =>
    (
      await pool.query<{ version: number; content: string }>(
        'SELECT version, content FROM document_contents WHERE workspace_id = $1 AND document_id = $2 ORDER BY version',
        [WS, id],
      )
    ).rows;

  /** What the previous release reads and writes: the metadata object, and nothing else. */
  const metadataOf = async (id: string): Promise<Record<string, unknown>> => {
    const { rows } = await pool.query<{ metadata: Record<string, unknown> }>(
      'SELECT metadata FROM documents WHERE id = $1',
      [id],
    );
    return rows[0]?.metadata ?? {};
  };

  it('is stored by version, byte for byte, and is still where the previous release looks', async () => {
    const { id } = await create();
    expect(await texts(id)).toEqual([{ version: 1, content: TEXT }]);
    expect((await repository.get(WS, id))?.metadata['raw_content']).toBe(TEXT);
    expect((await metadataOf(id))['raw_content']).toBe(TEXT);
  });

  it('follows the version when it is replaced', async () => {
    const { id } = await create();
    await repository.update(WS, id, { bump_version: true, metadata: { raw_content: 'second' } });
    expect(await texts(id)).toEqual([{ version: 2, content: 'second' }]);
    await repository.updateWithVersionBump(WS, id, {
      collection_id: COL,
      name: 'notes.txt',
      source_type: 'raw',
      sha256_hash: 'h3',
      metadata: { raw_content: 'third', loaded_chunks: '[]' },
    });
    expect(await texts(id)).toEqual([{ version: 3, content: 'third' }]);
    expect((await repository.get(WS, id))?.metadata).toEqual({ raw_content: 'third', loaded_chunks: '[]' });
  });

  it('is not touched by a change of status, of job or of caller fields', async () => {
    const { id } = await create();
    const rowVersion = async (): Promise<unknown> =>
      (await pool.query('SELECT xmin, ctid FROM document_contents WHERE document_id = $1', [id])).rows;
    const before = await rowVersion();
    await repository.update(WS, id, { status: 'processing', job_id: 'job-1' });
    await repository.update(WS, id, { caller_metadata: { team: 'sales', raw_content: 'reached' } });
    expect(await rowVersion()).toEqual(before);
    expect((await repository.get(WS, id))?.metadata).toEqual({ raw_content: TEXT, team: 'sales', job_id: 'job-1' });
  });

  it('is the new one when the previous release replaced it', async () => {
    const { id } = await create();
    await repository.update(WS, id, { job_id: 'job-1' });
    await pool.query(
      `UPDATE documents SET version = version + 1, metadata = '{"raw_content": "written by the previous release"}' WHERE id = $1`,
      [id],
    );
    expect((await repository.get(WS, id))?.metadata).toEqual({ raw_content: 'written by the previous release' });
    expect((await repository.list(WS))[0]?.metadata['raw_content']).toBe('written by the previous release');
  });

  it('is found when the next release has taken it out of metadata', async () => {
    const { id } = await create();
    await repository.update(WS, id, { job_id: 'job-1' });
    await pool.query("UPDATE documents SET metadata = metadata - 'raw_content' - 'job_id' WHERE id = $1", [id]);
    const expected = { raw_content: TEXT, team: 'ops', job_id: 'job-1' };
    expect((await repository.get(WS, id))?.metadata).toEqual(expected);
    expect((await repository.list(WS))[0]?.metadata).toEqual(expected);
    const outcome = await repository.updateIfUnchanged(WS, id, { status: 'processing' }, { jobId: 'job-1' });
    expect(outcome.outcome).toBe('updated');
  });

  it('is the text of its own version for a writer that waited for another', async () => {
    const { id } = await create();
    const append = async (line: string): Promise<void> => {
      for (;;) {
        const seen = await repository.get(WS, id);
        const outcome = await repository.updateIfUnchanged(
          WS,
          id,
          { bump_version: true, metadata: { raw_content: `${String(seen?.metadata['raw_content'])}\n${line}` } },
          { version: seen?.version ?? 0 },
        );
        if (outcome.outcome === 'updated') return;
      }
    };
    const lines = Array.from({ length: 8 }, (_, n) => `line ${String(n)}`);
    await Promise.all(lines.map(append));
    const [text] = await texts(id);
    expect(text?.version).toBe(9);
    expect(text?.content.split('\n').filter((line) => line.startsWith('line ')).sort()).toEqual(lines);
  });

  it('goes away with the document', async () => {
    const { id } = await create();
    await repository.delete(WS, id);
    expect(await texts(id)).toEqual([]);
  });
});
