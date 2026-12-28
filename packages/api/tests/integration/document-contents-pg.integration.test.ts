/** Where the text of a document is stored, and how it leaves the place it had before (#343). */
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { moveDocumentTexts } from '../../src/server/queue/document-texts-move.js';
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

  const metadataOf = async (id: string): Promise<Record<string, unknown>> => {
    const { rows } = await pool.query<{ metadata: Record<string, unknown> }>(
      'SELECT metadata FROM documents WHERE id = $1',
      [id],
    );
    return rows[0]?.metadata ?? {};
  };

  it('is stored by version, byte for byte, and nowhere else', async () => {
    const created = await create();
    const { id } = created;
    await repository.update(WS, id, { job_id: 'job-1' });
    expect(created.metadata).toEqual({ raw_content: TEXT, team: 'ops' });
    expect(await texts(id)).toEqual([{ version: 1, content: TEXT }]);
    expect((await repository.get(WS, id))?.metadata).toEqual({ raw_content: TEXT, team: 'ops', job_id: 'job-1' });
    expect(await metadataOf(id)).toEqual({ team: 'ops' });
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

  /** As the releases before `document_contents` stored a document. */
  const storeAsBefore = async (id: string, sourceType: string, metadata: Record<string, unknown>): Promise<void> => {
    await pool.query(
      `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, source_uri, sha256_hash, version, metadata)
       VALUES ($1, $2, $3, 'ready', $1, $4, 'https://example.com', $1, 3, $5)`,
      [id, WS, COL, sourceType, metadata],
    );
  };

  it('survives a change of status when an older release left it in metadata', async () => {
    await storeAsBefore('old', 'raw', { raw_content: TEXT, job_id: 'job-1', team: 'ops' });
    const outcome = await repository.updateIfUnchanged(WS, 'old', { status: 'ready' }, { jobId: 'job-1' });
    expect(outcome.outcome).toBe('updated');
    expect((await repository.get(WS, 'old'))?.metadata).toEqual({ raw_content: TEXT, job_id: 'job-1', team: 'ops' });
    expect(await metadataOf('old')).toEqual({ team: 'ops' });
  });

  it('is moved out of metadata, with what the API answers unchanged', async () => {
    const page = `${TEXT}\n[[Travel]]`;
    await storeAsBefore('file', 'raw', { raw_content: TEXT, loaded_chunks: '[]', job_id: 'job-1', team: 'ops' });
    await storeAsBefore('page', 'wiki', { raw_content: page, okf: { type: 'note' } });
    await storeAsBefore('empty', 'raw', { raw_content: '' });
    await storeAsBefore('none', 'url', { job_id: 'job-2' });
    for (let n = 0; n < 250; n += 1) await storeAsBefore(`many-${String(n)}`, 'raw', { raw_content: `text ${String(n)}` });
    const before = await repository.list(WS);

    expect(await moveDocumentTexts(pool)).toBe(254);
    const byId = (documents: Document[]): Document[] => [...documents].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(byId(await repository.list(WS))).toEqual(byId(before));
    const { rows } = await pool.query(`SELECT id FROM documents WHERE metadata ?| ARRAY['raw_content', 'loaded_chunks', 'job_id']`);
    expect(rows).toEqual([]);
    expect(await texts('page')).toEqual([{ version: 3, content: page }]);
    const { rows: links } = await pool.query<{ links: { target: string }[] }>(`SELECT links FROM document_contents WHERE document_id = 'page'`);
    expect(JSON.stringify(links[0]?.links)).toContain('Travel');
    expect(await moveDocumentTexts(pool)).toBe(0);
  });

  it('is not removed from metadata when the stored one differs', async () => {
    const { id } = await create();
    await pool.query(`UPDATE documents SET metadata = '{"raw_content": "another"}' WHERE id = $1`, [id]);
    await storeAsBefore('zz', 'raw', { raw_content: TEXT });
    await expect(moveDocumentTexts(pool)).rejects.toThrow('1 documents keep a text in metadata');
    expect(await metadataOf(id)).toEqual({ raw_content: 'another' });
    expect(await metadataOf('zz')).toEqual({});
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
