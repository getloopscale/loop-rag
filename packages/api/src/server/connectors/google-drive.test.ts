/** The Google Drive connection against a server that answers as Drive does: in pages, with folders and a trash. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { SourceRef } from 'looprag-core/connectors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makePdf, proseLines } from '../../../tests/support/pdf.js';

import { SourceUnavailableError } from './connector-sync.js';
import { createGoogleDriveClient } from './google-drive-client.js';
import { createGoogleDriveConnector } from './google-drive-connector.js';

const GOOGLE = 'application/vnd.google-apps.';
const doc = (id: string, more: object = {}) => ({ id, name: `${id}.gdoc`, mimeType: `${GOOGLE}document`, modifiedTime: '2026-12-01T00:00:00Z', ...more });

describe('a Google Drive connection', () => {
  let server: Server;
  let answer: (url: URL) => { status?: number; body: unknown };
  let asked: URL[];
  const connector = () => createGoogleDriveConnector(createGoogleDriveClient('token', `http://127.0.0.1:${(server.address() as AddressInfo).port}/`));
  const list = async (cursor?: string) => {
    const found = await connector().discover(cursor);
    const sources: SourceRef[] = [];
    for await (const source of found.sources) sources.push(source);
    return { ...found, sources };
  };

  beforeEach(async () => {
    asked = [];
    server = createServer((request, response) => {
      const url = new URL(request.url!, 'http://drive');
      asked.push(url);
      const { status = 200, body } = url.pathname.endsWith('/changes/startPageToken') ? { body: { startPageToken: '40' } } : answer(url);
      response.writeHead(status, { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' });
      response.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  it('lists every page of files, and marks where the changes start before it lists', async () => {
    answer = (url) => ({ body: url.searchParams.get('pageToken') === 'p2' ? { files: [doc('b')] } : { files: [doc('a')], nextPageToken: 'p2' } });
    const { sources, nextCursor, isComplete } = await list();
    expect(sources.map(({ externalId }) => externalId)).toEqual(['a', 'b']);
    expect(asked[0]!.pathname).toContain('startPageToken');
    expect(isComplete?.()).toBe(true);
    expect((await list(nextCursor)).isComplete?.()).not.toBe(true);
  });

  it('reads every page of changes and goes on from the last one', async () => {
    answer = () => ({ body: { files: [] } });
    const { nextCursor } = await list();
    answer = (url) =>
      ({ body: url.searchParams.get('pageToken') === '41'
        ? { changes: [{ fileId: 'b', removed: true }], newStartPageToken: '42' }
        : { changes: [{ fileId: 'a', removed: false, file: doc('a') }], nextPageToken: '41' } });
    const changes = await list(nextCursor);
    expect(changes.sources.map(({ externalId, removed }) => [externalId, removed ?? false])).toEqual([['a', false], ['b', true]]);
    asked = [];
    await list(changes.nextCursor);
    expect(asked[0]!.searchParams.get('pageToken')).toBe('42');
  });

  it('lists the whole Drive once for a connection from before, which missed files', async () => {
    answer = () => ({ body: { files: [doc('a')] } });
    expect((await list('39')).sources).toHaveLength(1);
  });

  describe('when the list of files is late', () => {
    const START = Date.parse('2026-12-01T12:00:00Z');
    const at = (minutes: number) => vi.setSystemTime(START + minutes * 60_000);
    /** `a` was in the list from the start and `b` was not. `c` is in the changes, and `gone` is still in the list. */
    const drive = (url: URL) =>
      url.pathname.endsWith('/changes')
        ? { body: { changes: [{ fileId: 'c', removed: false, file: doc('c') }, { fileId: 'gone', removed: true }], newStartPageToken: '41' } }
        : { body: { files: [doc('a'), doc('b'), doc('gone')] } };
    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
    afterEach(() => vi.useRealTimers());

    it('lists the whole Drive once more, some minutes later, and then asks only for the changes', async () => {
      at(0);
      answer = () => ({ body: { files: [doc('a')] } });
      let { nextCursor } = await list();
      answer = drive;
      at(1);
      const soon = await list(nextCursor);
      expect(soon.sources.map(({ externalId }) => externalId)).toEqual(['c', 'gone']);
      ({ nextCursor } = soon);
      at(60);
      const again = await list(nextCursor);
      expect(again.sources.map(({ externalId, removed }) => [externalId, removed ?? false])).toEqual([
        ['c', false], ['gone', true], ['a', false], ['b', false],
      ]);
      expect(again.isComplete?.(), 'a late list removes nothing').not.toBe(true);
      asked = [];
      at(120);
      await list(again.nextCursor);
      expect(asked.map((url) => url.pathname.split('/').at(-1))).toEqual(['changes']);
    });

    it('lists it once more for a connection that asked only for the changes', async () => {
      answer = drive;
      const again = await list('v2:40');
      expect(again.sources.map(({ externalId }) => externalId)).toContain('b');
      expect(again.isComplete?.()).not.toBe(true);
      expect((await list(again.nextCursor)).sources.map(({ externalId }) => externalId)).toEqual(['c', 'gone']);
    });
  });

  it('removes what is in the trash and leaves out what has no text', async () => {
    const files = [doc('a', { trashed: true }), { id: 'f', name: 'Folder', mimeType: `${GOOGLE}folder` }, { id: 'v', name: 'v.mp4', mimeType: 'video/mp4' }, doc('b')];
    answer = () => ({ body: { files } });
    const seen = [['a', true], ['b', false]];
    const first = await list();
    expect(first.sources.map(({ externalId, removed }) => [externalId, removed ?? false])).toEqual(seen);
    // One that was read before and is not wanted any more is gone, so the run removes it.
    await expect(connector().fetch({ externalId: 'v', name: 'v.mp4', mimeType: 'video/mp4' })).rejects.toThrow(new SourceUnavailableError('v'));
  });

  it('tells who reads each file, and when it cannot know', async () => {
    const user = (emailAddress: string, more: object = {}) => ({ type: 'user', emailAddress, ...more });
    const files = [
      doc('shared', { permissions: [user('Ana@Example.com'), user('Ben@example.com', { expirationTime: '2999-01-01T00:00:00Z' })] }),
      doc('over', { permissions: [user('old@example.com', { expirationTime: '2020-01-01T00:00:00Z' }), user('gone@example.com', { deleted: true }), user('part@example.com', { view: 'published' })] }),
      doc('group', { permissions: [{ type: 'group', emailAddress: 'team@example.com' }, user('ana@example.com')] }),
      doc('company', { permissions: [{ type: 'domain', domain: 'Example.com', allowFileDiscovery: true }] }),
      doc('public', { permissions: [{ type: 'anyone', allowFileDiscovery: true }] }),
      doc('link', { permissions: [{ type: 'anyone', allowFileDiscovery: false }, { type: 'domain', domain: 'example.com' }] }),
      doc('not-shown'),
      doc('trash', { trashed: true, permissions: [user('ana@example.com')] }),
    ];
    answer = (url) => ({ body: url.pathname.endsWith('/about') ? { user: { emailAddress: 'Me@example.com' } } : { files } });
    const me = 'user:me@example.com';
    expect(Object.fromEntries(await connector().listReaders!())).toEqual({
      shared: { readers: ['user:ana@example.com', 'user:ben@example.com', me] },
      over: { readers: [me] },
      group: { readers: ['user:ana@example.com', me], unknown: 'groups' },
      company: { readers: ['domain:example.com', me] },
      public: { readers: ['anyone', me] },
      link: { readers: [me] },
      'not-shown': { readers: [me], unknown: 'not_shown' },
    });
    expect(asked.find((url) => url.pathname.endsWith('/files'))!.searchParams.get('fields')).toContain('permissions(type,emailAddress');
  });

  it('gives no readers when Drive does not say whose connection it is', async () => {
    answer = (url) => ({ body: url.pathname.endsWith('/about') ? {} : { files: [doc('a')] } });
    await expect(connector().listReaders!()).rejects.toThrow();
  });

  it('reads the text of a PDF, and where its pages start', async () => {
    answer = () => ({ body: makePdf([proseLines('travel'), proseLines('refund')]) });
    const { text, page_starts: pages } = await connector().fetch({ externalId: 'p', name: 'p.pdf', mimeType: 'application/pdf' });
    expect(text).toContain('The travel rule number');
    expect(pages?.map(([, page]) => page)).toEqual([1, 2]);
  });

  it('exports a spreadsheet as xlsx, and says when it cannot be opened', async () => {
    answer = () => ({ body: Buffer.from('not a workbook') });
    await expect(connector().fetch({ externalId: 's', name: 's', mimeType: `${GOOGLE}spreadsheet` })).rejects.toMatchObject({ name: 'SourceUnavailableError', cause: { name: 'FileParseError' } });
    expect(asked.at(-1)!.searchParams.get('mimeType')).toContain('spreadsheetml.sheet');
  });

  it('exports what only Google can open', async () => {
    answer = () => ({ body: Buffer.from('the text') });
    for (const [kind, format] of [['document', 'text/plain'], ['presentation', 'text/plain']]) {
      expect((await connector().fetch({ externalId: 'x', name: 'x', mimeType: GOOGLE + kind! })).text).toContain('the text');
      expect(asked.at(-1)!.pathname).toContain('/export');
      expect(asked.at(-1)!.searchParams.get('mimeType')).toBe(format);
    }
  });

  it('keeps a file over the limit as one that failed, without reading it', async () => {
    answer = () => ({ body: { files: [{ id: 'big', name: 'big.pdf', mimeType: 'application/pdf', size: String(2 ** 31) }] } });
    expect((await list()).sources[0]!.error?.name).toBe('DriveFileTooLargeError');
  });

  it('knows that Drive asked to wait, which it says with 403', async () => {
    answer = () => ({ status: 403, body: { error: { code: 403, message: 'slow down', errors: [{ reason: 'userRateLimitExceeded' }] } } });
    await expect(connector().fetch({ externalId: 'a', name: 'a', mimeType: `${GOOGLE}document` })).rejects.toMatchObject({ status: 429 });
  });
});
