/** The uploaded files, over HTTP, on PostgreSQL and on a server that speaks S3 (#423). */
import { createHash } from 'node:crypto';

import { CreateBucketCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { tenantScopedPool } from 'looprag-core/tenant-isolation';
import pg, { type Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createS3OriginalStorage, type OriginalStorage } from '../../src/server/originals/original-storage.js';
import { createOriginals, sweepOriginals } from '../../src/server/originals/originals.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';

const endpoint = process.env['LOOPRAG_TEST_S3_ENDPOINT'];
if (endpoint === undefined && process.env['REQUIRE_INTEGRATION'] === 'true') {
  throw new Error('LOOPRAG_TEST_S3_ENDPOINT is not set: the lane that needs the storage has to have one');
}
const COL = 'col_files';
const HTML = '<html><body><h1>Refunds</h1><p>Refunds take five working days.</p></body></html>\r\n';
const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

describe.skipIf(endpoint === undefined || process.env['LOOPRAG_PG_URI'] === undefined)('the uploaded files', () => {
  setupCleanDb({ beforeEach, afterAll });
  const bucket = `originals-${Date.now()}`;
  const config = { bucket, region: 'us-east-1', endpoint: endpoint!, credentials: { accessKeyId: 'test-access', secretAccessKey: 'test-secret' } };
  const storage = createS3OriginalStorage(config);
  const s3 = new S3Client({ ...config, forcePathStyle: true });
  let pool: Pool;
  let call: TestCall;

  const clientOf = async (workspace: string, kept: OriginalStorage | null = storage): Promise<TestCall> =>
    createWorkspaceClient(workspace, {
      queue: createRecordingQueue().queue,
      ...(kept === null ? {} : { originals: createOriginals(pool, kept) }),
    });
  const stored = async (): Promise<string[]> =>
    ((await s3.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents ?? []).map((object) => object.Key!);
  const upload = async (
    client: TestCall, content: string | Uint8Array, { name = 'política (v1).html', fields = {}, to = ['POST', '/v1/documents'] as [string, string] } = {},
  ): ReturnType<TestCall> => {
    const form = new FormData();
    form.set('file', new File([content], name, { type: 'text/html' }));
    for (const [key, value] of Object.entries({ collection_id: COL, ...fields })) form.set(key, value);
    return client(...to, form);
  };
  const download = async (id: string): Promise<{ bytes: Uint8Array; disposition: string | null }> => {
    const res = await fetch((await call('GET', `/v1/documents/${id}/original`)).body.url as string);
    expect(res.status).toBe(200);
    return { bytes: new Uint8Array(await res.arrayBuffer()), disposition: res.headers.get('content-disposition') };
  };

  beforeAll(async () => {
    // The container may have started a moment ago.
    await vi.waitFor(() => s3.send(new CreateBucketCommand({ Bucket: bucket })), { timeout: 20_000, interval: 500 });
  });
  beforeEach(async () => {
    pool = await getPool();
    await seedWorkspaceCollection('default', COL);
    // What the tests before left in the bucket.
    for (const key of await stored()) await storage.remove(key);
    call = await clientOf('default');
  });

  it('gives back the same bytes, as a download with the name of the file', async () => {
    const created = await upload(call, HTML);
    expect(created.status, JSON.stringify(created.body)).toBe(202);

    const original = await call('GET', `/v1/documents/${created.body.id}/original`);
    expect(original.body).toMatchObject({
      name: 'política (v1).html', mime: 'text/html', size_bytes: HTML.length, sha256: sha256(HTML),
    });
    const { bytes, disposition } = await download(created.body.id as string);
    expect(sha256(bytes)).toBe(sha256(HTML));
    expect(disposition).toBe("attachment; filename*=UTF-8''pol%C3%ADtica%20%28v1%29.html");
  });

  it('answers 404 to another workspace, and to a document without a file', async () => {
    const { body } = await upload(call, HTML);
    await seedWorkspaceCollection('other', 'col_other');
    const other = await clientOf('other');

    expect((await other('GET', `/v1/documents/${body.id}/original`)).status).toBe(404);
    expect((await other('POST', `/v1/documents/${body.id}/reprocess`)).status).toBe(404);
    const text = await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'note', content: 'no file here' });
    expect((await call('GET', `/v1/documents/${text.body.id}/original`)).body).toMatchObject({ error: 'original_not_found' });
  });

  it('reads the text again from the file, and keeps the file', async () => {
    const { body } = await upload(call, HTML);
    const id = body.id as string;
    // As a worse parser would have left it.
    await pool.query("UPDATE document_contents SET content = 'garbled' WHERE document_id = $1", [id]);

    const again = await call('POST', `/v1/documents/${id}/reprocess`);

    expect(again.status, JSON.stringify(again.body)).toBe(202);
    expect(again.body).toMatchObject({ status: 'pending', version: 2 });
    expect((await call('GET', `/v1/documents/${id}/content`)).body.content).toContain('Refunds take five working days.');
    expect(sha256((await download(id)).bytes)).toBe(sha256(HTML));
  });

  it('lets go of the file when the document gets another text', async () => {
    const { body } = await upload(call, HTML);
    const id = body.id as string;
    const second = HTML.replace('five', 'ten');
    expect((await upload(call, second, { to: ['PUT', `/v1/documents/${id}/file`] })).status).toBe(202);
    expect(sha256((await download(id)).bytes)).toBe(sha256(second));
    expect(await sweepOriginals(pool, storage)).toBe(1);
    expect(await stored()).toHaveLength(1);

    await call('PUT', `/v1/documents/${id}/raw`, { content: 'typed by hand' });
    expect((await call('GET', `/v1/documents/${id}/original`)).status).toBe(404);
    expect(await sweepOriginals(pool, storage)).toBe(1);
    expect(await stored()).toEqual([]);
  });

  it('removes the file after its document is gone, and when its collection goes for good', async () => {
    const first = await upload(call, HTML);
    await upload(call, HTML.replace('five', 'ten'));
    expect(await sweepOriginals(pool, storage)).toBe(0);

    await call('DELETE', `/v1/documents/${first.body.id}`);
    expect(await sweepOriginals(pool, storage)).toBe(1);
    await call('DELETE', `/v1/collections/${COL}`);
    expect(await sweepOriginals(pool, storage), 'the collection is in the trash').toBe(0);
    await call('DELETE', `/v1/trash/${COL}`);
    expect(await sweepOriginals(pool, storage)).toBe(1);
    expect(await stored()).toEqual([]);
  });

  it('leaves nothing behind when the process dies between the file and the document', async () => {
    await createOriginals(pool, storage).keep('default', { bytes: Buffer.from(HTML), mime: 'text/html', name: 'a.html' });
    expect(await stored()).toHaveLength(1);

    expect(await sweepOriginals(pool, storage), 'the upload may still be running').toBe(0);
    await pool.query("UPDATE original_files SET created_at = now() - interval '61 minutes'");
    expect(await sweepOriginals(pool, storage)).toBe(1);
    expect(await stored()).toEqual([]);
  });

  it('gives the file to a document that had the same text and no file', async () => {
    const withoutStorage = await clientOf('default', null);
    const { body } = await upload(withoutStorage, HTML);
    expect((await withoutStorage('GET', `/v1/documents/${body.id}/original`)).status).toBe(404);

    const again = await upload(call, HTML);

    expect(again.status).toBe(200);
    expect(again.body.id).toBe(body.id);
    expect(sha256((await download(body.id as string)).bytes)).toBe(sha256(HTML));
  });

  it('refuses the upload when the storage does not answer, and creates no document', async () => {
    const down = await clientOf('default', { ...storage, put: vi.fn().mockRejectedValue(new Error('ECONNREFUSED bucket-name')) });

    const refused = await upload(down, HTML);

    expect(refused.status).toBe(503);
    expect(refused.body.error).toBe('storage_unavailable');
    expect(JSON.stringify(refused.body)).not.toContain('bucket-name');
    expect((await pool.query('SELECT 1 FROM documents')).rowCount).toBe(0);
  });

  it('keeps the row when the storage does not remove the file', async () => {
    const { body } = await upload(call, HTML);
    await call('DELETE', `/v1/documents/${body.id}`);

    await expect(sweepOriginals(pool, { remove: () => Promise.reject(new Error('timeout')) })).rejects.toThrow('timeout');
    expect(await sweepOriginals(pool, storage)).toBe(1);
  });

  it('works for a request whose role is bound by row level security', async () => {
    const role = 'rag_app_originals_test';
    const drop = async (): Promise<void> => {
      if ((await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount === 0) return;
      await pool.query(`DROP OWNED BY ${role}`);
      await pool.query(`DROP ROLE ${role}`);
    };
    await drop();
    await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD 'test' NOSUPERUSER NOBYPASSRLS`);
    await pool.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
    const uri = new URL(process.env['LOOPRAG_PG_URI']!);
    uri.username = role;
    uri.password = 'test';
    const bound = tenantScopedPool(new pg.Pool({ connectionString: uri.toString(), max: 4 }));
    try {
      const options = { pool: bound, queue: createRecordingQueue().queue, originals: createOriginals(bound, storage) };
      const client = await createWorkspaceClient('default', options);
      const created = await upload(client, HTML);
      expect(created.status, JSON.stringify(created.body)).toBe(202);
      expect((await client('GET', `/v1/documents/${created.body.id}/original`)).body.sha256).toBe(sha256(HTML));
      expect((await client('DELETE', `/v1/documents/${created.body.id}`)).status).toBe(204);
      expect(await sweepOriginals(pool, storage)).toBe(1);
    } finally {
      await bound.end();
      await drop();
    }
  });
});
