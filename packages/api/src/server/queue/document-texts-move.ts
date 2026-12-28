/**
 * Moves what older releases left in `documents.metadata`: the text of a document to
 * `document_contents`, and the id of its job to `ingest_job_id` (#343). Reads and writes work
 * before, during and after it. It spans every workspace, so only the worker runs it.
 */
import { parseWikilinks } from 'looprag-core/pipeline';
import type { Pool, PoolClient } from 'pg';

import { COLUMN_METADATA_KEYS } from '../store/document-metadata.js';

const BATCH = 200;
const KEYS_SQL = `ARRAY[${COLUMN_METADATA_KEYS.map((key) => `'${key}'`).join(', ')}]`;
/** The text in `metadata`, or NULL. The API ignores one that is not a string. */
const TEXT_SQL = `CASE WHEN jsonb_typeof(d.metadata->'raw_content') = 'string' THEN d.metadata->>'raw_content' END`;

/** Returns how many documents were moved. Several workers may run it: one waits for the batch of the other. */
export async function moveDocumentTexts(
  pool: Pick<Pool, 'connect'>,
  stopped: () => boolean = () => false,
): Promise<number> {
  let moved = 0;
  let different = 0;
  for (let after: string | undefined = ''; after !== undefined && !stopped(); ) {
    const batch = await moveBatch(pool, after);
    moved += batch.moved;
    different += batch.found - batch.moved;
    after = batch.last;
  }
  if (different > 0) {
    throw new Error(`${String(different)} documents keep a text in metadata that differs from the stored one (${String(moved)} moved)`);
  }
  return moved;
}

async function moveBatch(
  pool: Pick<Pool, 'connect'>,
  after: string,
): Promise<{ readonly found: number; readonly moved: number; readonly last: string | undefined }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM documents WHERE id > $1 AND metadata ?| ${KEYS_SQL} ORDER BY id LIMIT $2 FOR UPDATE`,
      [after, BATCH],
    );
    const ids = rows.map(({ id }) => id);
    const moved = ids.length === 0 ? 0 : await move(client, ids);
    await client.query('COMMIT');
    return { found: ids.length, moved, last: ids.at(-1) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function move(client: PoolClient, ids: readonly string[]): Promise<number> {
  await client.query(
    `INSERT INTO document_contents (workspace_id, document_id, version, content, loaded_chunks, created_at, name, okf)
     SELECT d.workspace_id, d.id, d.version, ${TEXT_SQL},
            CASE WHEN jsonb_typeof(d.metadata->'loaded_chunks') = 'string' THEN d.metadata->>'loaded_chunks' END,
            d.updated_at,
            CASE WHEN d.source_type = 'wiki' THEN d.name END,
            CASE WHEN d.source_type = 'wiki' THEN d.metadata->'okf' END
       FROM documents d
      WHERE d.id = ANY ($1) AND ${TEXT_SQL} IS NOT NULL
     ON CONFLICT (workspace_id, document_id, version) DO NOTHING`,
    [ids],
  );
  const { rows: pages } = await client.query<{ workspace_id: string; id: string; version: number; content: string }>(
    `SELECT d.workspace_id, d.id, d.version, t.content
       FROM documents d
       JOIN document_contents t ON t.workspace_id = d.workspace_id AND t.document_id = d.id AND t.version = d.version
      WHERE d.id = ANY ($1) AND d.source_type = 'wiki' AND t.links IS NULL`,
    [ids],
  );
  for (const { workspace_id, id, version, content } of pages) {
    await client.query(
      'UPDATE document_contents SET links = $4 WHERE workspace_id = $1 AND document_id = $2 AND version = $3',
      [workspace_id, id, version, JSON.stringify(parseWikilinks(content))],
    );
  }
  // Only once the stored text is the same, byte for byte: the other copy goes away here.
  const { rowCount } = await client.query(
    `UPDATE documents d SET ingest_job_id = d.metadata->>'job_id', metadata = d.metadata - ${KEYS_SQL}
      WHERE d.id = ANY ($1)
        AND (${TEXT_SQL} IS NULL OR EXISTS (
          SELECT 1 FROM document_contents t
           WHERE t.workspace_id = d.workspace_id AND t.document_id = d.id AND t.version = d.version
             AND convert_to(t.content, 'UTF8') = convert_to(${TEXT_SQL}, 'UTF8')))`,
    [ids],
  );
  return rowCount ?? 0;
}
