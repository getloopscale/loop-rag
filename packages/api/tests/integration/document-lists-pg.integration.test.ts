/** Lists of documents on PostgreSQL: bounded queries, served by an index, without the text (#348). */
import { randomBytes } from 'node:crypto';

import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

import { createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { closePool, getPool, truncateAll } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const WORKSPACE = 'ws_lists';
const COLLECTION = 'col_lists';
const TEXT_BYTES = 4_000;

/** Pages of text that does not compress, as real text is stored outside the row. */
async function seedPages(pool: Pool, workspaceId: string, collectionId: string, pages: number): Promise<void> {
  await pool.query(
    `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, metadata, created_at)
     SELECT $2 || '_' || lpad(n::text, 5, '0'), $1, $2, 'ready', 'page ' || n || '.md', 'wiki',
            jsonb_build_object('raw_content', $4::text || n, 'loaded_chunks', $4::text, 'team', 'support',
                               'okf', jsonb_build_object('type', 'concept')),
            -- groups of ten share a timestamp, and the groups are one microsecond apart
            timestamptz '2026-12-01 00:00:00Z' + (n / 10) * interval '1 microsecond'
       FROM generate_series(1, $3::int) n`,
    [workspaceId, collectionId, pages, randomBytes(TEXT_BYTES / 2).toString('hex')],
  );
}

interface CapturedQuery {
  readonly text: string;
  readonly values: unknown[];
}

/** A pool that remembers the queries that went through it. */
function capturingPool(pool: Pool): { pool: Pool; queries: CapturedQuery[] } {
  const queries: CapturedQuery[] = [];
  const captured = new Proxy(pool, {
    get(target, key) {
      if (key !== 'query') return Reflect.get(target, key) as unknown;
      return (query: string | { text: string }, values: unknown[] = []) => {
        queries.push({ text: typeof query === 'string' ? query : query.text, values });
        return (target.query as (q: unknown, v: unknown[]) => unknown).call(target, query, values);
      };
    },
  });
  return { pool: captured, queries };
}

interface PlanNode {
  readonly 'Node Type': string;
  readonly 'Relation Name'?: string;
  readonly 'Actual Rows': number;
  readonly Plans?: readonly PlanNode[];
}

function flatten(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(flatten)];
}

async function planOf(pool: Pool, query: CapturedQuery): Promise<PlanNode[]> {
  const { rows } = await pool.query<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(
    `EXPLAIN (ANALYZE, FORMAT JSON) ${query.text}`,
    query.values,
  );
  return flatten(rows[0]!['QUERY PLAN'][0]!.Plan);
}

describeIntegration('document lists on PostgreSQL', () => {
  let call: TestCall;

  beforeAll(async () => {
    await truncateAll();
    const pool = await getPool();
    await seedWorkspaceCollection(WORKSPACE, COLLECTION);
    await seedPages(pool, WORKSPACE, COLLECTION, 250);
    for (let n = 1; n <= 20; n++) {
      await seedWorkspaceCollection(`ws_other_${n}`, `col_other_${n}`);
      await seedPages(pool, `ws_other_${n}`, `col_other_${n}`, 150);
    }
    await pool.query('ANALYZE documents');
    call = await createWorkspaceClient(WORKSPACE);
  });

  afterAll(async () => {
    await truncateAll();
    await closePool();
  });

  it.each([
    ['one collection', { collection_id: COLLECTION }],
    ['a whole workspace', {}],
  ])('reads only the rows of the page, through an index: %s', async (_name, scope) => {
    const { pool, queries } = capturingPool(await getPool());
    const page = await createPostgresDocumentsRepository(pool).listPage(WORKSPACE, { ...scope, limit: 20 });

    expect(page.items).toHaveLength(20);
    expect(queries).toHaveLength(1);
    const plan = await planOf(await getPool(), queries[0]!);
    expect(plan.map((node) => node['Node Type'])).not.toContain('Seq Scan');
    expect(plan.map((node) => node['Node Type'])).not.toContain('Sort');
    const read = plan.filter((node) => node['Relation Name'] === 'documents');
    expect(read.length).toBeGreaterThan(0);
    for (const node of read) expect(node['Actual Rows']).toBeLessThanOrEqual(21);
  });

  it('leaves the text out of the items and keeps the other metadata', async () => {
    const list = await call('GET', `/v1/documents?collection_id=${COLLECTION}&limit=20&offset=20`);

    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(20);
    expect(list.headers.get('x-total-count')).toBe('250');
    expect(list.body.items[0].metadata).toEqual({ team: 'support', okf: { type: 'concept' } });
    expect(JSON.stringify(list.body).length).toBeLessThan(TEXT_BYTES * 3);

    const one = await call('GET', `/v1/documents/${String(list.body.items[0].id)}`);
    expect(one.body.metadata.raw_content.length).toBeGreaterThan(TEXT_BYTES - 1);
  });

  it('walks every document once with the cursor, while others are created', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let page = 0;
    do {
      const query: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      const res = await call('GET', `/v1/documents?collection_id=${COLLECTION}&limit=33${query}`);
      expect(res.status).toBe(200);
      seen.push(...(res.body.items as { id: string }[]).map((item) => item.id));
      cursor = res.body.next_cursor as string | null;
      page += 1;
      await (await getPool()).query(
        `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type)
         VALUES ($1, $2, $3, 'ready', 'new', 'raw')`,
        [`new_${page}`, WORKSPACE, COLLECTION],
      );
    } while (cursor !== null && page < 50);

    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.filter((id) => id.startsWith(COLLECTION))).toHaveLength(250);
    await (await getPool()).query(`DELETE FROM documents WHERE id LIKE 'new_%'`);
  });

  it('lists the wiki pages in full, or one page at a time', async () => {
    const all = await call('GET', `/v1/wiki/pages?collection_id=${COLLECTION}`);
    expect(all.body.items).toHaveLength(250);
    expect(all.body.next_cursor).toBeNull();

    const first = await call('GET', `/v1/wiki/pages?collection_id=${COLLECTION}&limit=100`);
    expect(first.body.items).toHaveLength(100);
    const second = await call(
      'GET',
      `/v1/wiki/pages?collection_id=${COLLECTION}&limit=200&cursor=${encodeURIComponent(first.body.next_cursor as string)}`,
    );
    expect(second.body.items).toHaveLength(150);
    expect(second.body.next_cursor).toBeNull();
  });
});
