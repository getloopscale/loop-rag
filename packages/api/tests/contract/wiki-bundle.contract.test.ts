/**
 * GET /v1/wiki/bundle: the OKF bundle export, a .tar.gz of the collection's wiki pages.
 *
 * The archive is read with a minimal ustar reader below instead of the `tar` package, so
 * the test holds the response format while the library that writes it changes major
 * version (#281).
 */
import { gunzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryDocumentsRepository } from '../../src/server/store/documents-store.js';

const BLOCK = 512;

/** Regular-file entries of an uncompressed ustar archive, as path -> UTF-8 content. */
function readUstar(archive: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  let offset = 0;
  while (offset + BLOCK <= archive.length) {
    const header = archive.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const field = (start: number, length: number): string =>
      header.subarray(start, start + length).toString('utf8').replace(/\0.*$/su, '');
    const name = field(0, 100);
    const prefix = field(345, 155);
    const size = Number.parseInt(field(124, 12).trim() || '0', 8);
    const type = field(156, 1);
    offset += BLOCK;
    if (type === '0' || type === '') {
      files.set(prefix === '' ? name : `${prefix}/${name}`, archive.subarray(offset, offset + size).toString('utf8'));
    }
    offset += Math.ceil(size / BLOCK) * BLOCK;
  }
  return files;
}

async function seedWiki() {
  const repo = createInMemoryDocumentsRepository();
  const page = (name: string, rawContent: string, okf: Record<string, unknown>) =>
    repo.create('default', {
      collection_id: 'col_wiki',
      name,
      source_type: 'wiki',
      sha256_hash: `h-${name}`,
      metadata: { raw_content: rawContent, okf },
    });
  await page('alpha.md', 'Alpha body.', { title: 'Alpha', path: 'guides/alpha' });
  await page('escape.md', 'Escape body.', { title: 'Escape', path: '../../etc/escape' });
  await page('index.md', 'Stored index, never exported.', {});
  await repo.create('default', {
    collection_id: 'col_wiki',
    name: 'notes.txt',
    source_type: 'raw',
    sha256_hash: 'h-raw',
    metadata: { raw_content: 'Not a wiki page.' },
  });
  return repo;
}

describe('GET /v1/wiki/bundle', () => {
  it('answers 422 without a collection_id', async () => {
    const app = createApp({ documentsRepository: createInMemoryDocumentsRepository() });
    const res = await app.request('/v1/wiki/bundle');
    expect(res.status).toBe(422);
  });

  it('returns a gzip tarball with every wiki page and a generated index', async () => {
    const app = createApp({ documentsRepository: await seedWiki() });

    const res = await app.request('/v1/wiki/bundle?collection_id=col_wiki');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/gzip');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="okf-wiki-bundle.tar.gz"');
    const files = readUstar(gunzipSync(Buffer.from(await res.arrayBuffer())));
    const paths = [...files.keys()].sort();
    expect(paths).toContain('guides/alpha.md');
    expect(paths).toContain('index.md');
    expect(paths).toHaveLength(3);
    expect(files.get('guides/alpha.md')).toContain('Alpha body.');
    expect(files.get('index.md')).not.toContain('Stored index, never exported.');
    expect([...files.values()].join('\n')).not.toContain('Not a wiki page.');
  });

  it('keeps a hostile page path inside the bundle root', async () => {
    const app = createApp({ documentsRepository: await seedWiki() });

    const res = await app.request('/v1/wiki/bundle?collection_id=col_wiki');

    const files = readUstar(gunzipSync(Buffer.from(await res.arrayBuffer())));
    const escape = [...files.entries()].find(([, content]) => content.includes('Escape body.'));
    expect(escape).toBeDefined();
    expect(escape?.[0].startsWith('/')).toBe(false);
    expect(escape?.[0].split('/')).not.toContain('..');
  });
});
