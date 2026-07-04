/**
 * M14 — Microsoft365Client unit tests (hermetic, injected fetch).
 * Proves: delta nextLink→deltaLink pagination, 410 resync, 429 typed error +
 * Retry-After (int + EC-4 HTTP-date fallback), drive discovery, download.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createMicrosoft365Client,
  Microsoft365ApiError,
  type MicrosoftFetch,
} from './microsoft365-client.js';

/** Build a fake fetch that maps URL → a queued response (by call order per URL prefix). */
function routeFetch(routes: { match: (url: string) => boolean; res: FakeRes | FakeRes[] }[]): MicrosoftFetch {
  const counters = new Map<number, number>();
  return vi.fn(async (url: string) => {
    for (let i = 0; i < routes.length; i++) {
      const r = routes[i]!;
      if (r.match(url)) {
        if (Array.isArray(r.res)) {
          const n = counters.get(i) ?? 0;
          counters.set(i, n + 1);
          return toRes(r.res[Math.min(n, r.res.length - 1)]!);
        }
        return toRes(r.res);
      }
    }
    return toRes({ status: 404, json: { error: 'not_found' } });
  });
}
interface FakeRes { status: number; json?: unknown; headers?: Record<string, string>; buffer?: ArrayBuffer }
function toRes(f: FakeRes): Awaited<ReturnType<MicrosoftFetch>> {
  return {
    ok: f.status >= 200 && f.status < 300,
    status: f.status,
    headers: { get: (n: string) => f.headers?.[n.toLowerCase()] ?? null },
    json: async () => f.json ?? {},
    arrayBuffer: async () => f.buffer ?? new ArrayBuffer(0),
  };
}

describe('Microsoft365Client', () => {
  it('delta follows @odata.nextLink and returns the final @odata.deltaLink', async () => {
    const fetchImpl = routeFetch([
      {
        match: (u) => u.includes('/root/delta') && !u.includes('page2'),
        res: { status: 200, json: { value: [{ id: 'i1', name: 'a', file: { mimeType: 'text/plain' } }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/drives/d1/root/delta?page2' } },
      },
      {
        match: (u) => u.includes('page2'),
        res: { status: 200, json: { value: [{ id: 'i2', name: 'b', file: { mimeType: 'text/plain' } }], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/drives/d1/root/delta?token=DL' } },
      },
    ]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    const out = await client.delta('d1');
    expect(out.items.map((i) => i.id)).toEqual(['i1', 'i2']);
    expect(out.deltaLink).toBe('https://graph.microsoft.com/v1.0/drives/d1/root/delta?token=DL');
    expect(out.resync).toBeUndefined();
  });

  it('delta on a 410 Gone signals resync (drop the stale token)', async () => {
    const fetchImpl = routeFetch([{ match: (u) => u.includes('/root/delta'), res: { status: 410, json: { error: { code: 'resyncRequired' } } } }]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    const out = await client.delta('d1', 'https://graph.microsoft.com/v1.0/drives/d1/root/delta?token=OLD');
    expect(out.resync).toBe(true);
  });

  it('maps 429 to Microsoft365ApiError with status + numeric Retry-After', async () => {
    const fetchImpl = routeFetch([{ match: () => true, res: { status: 429, headers: { 'retry-after': '3' }, json: {} } }]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    await expect(client.delta('d1')).rejects.toMatchObject({ name: 'Microsoft365ApiError', status: 429, retryAfter: 3 });
  });

  it('EC-4: a Retry-After HTTP-date falls back to a numeric default (not NaN)', async () => {
    const fetchImpl = routeFetch([{ match: () => true, res: { status: 429, headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }, json: {} } }]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    let caught: unknown;
    await client.delta('d1').catch((e) => { caught = e; });
    expect(caught).toBeInstanceOf(Microsoft365ApiError);
    const retryAfter = (caught as Microsoft365ApiError).retryAfter;
    expect(typeof retryAfter).toBe('number');
    expect(Number.isNaN(retryAfter)).toBe(false);
    expect(retryAfter).toBe(10); // the documented DEFAULT_RETRY_AFTER_S
  });

  it('maps 503 to Microsoft365ApiError with status + Retry-After (parity with 429)', async () => {
    const fetchImpl = routeFetch([{ match: () => true, res: { status: 503, headers: { 'retry-after': '5' }, json: {} } }]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    await expect(client.delta('d1')).rejects.toMatchObject({ name: 'Microsoft365ApiError', status: 503, retryAfter: 5 });
  });

  it('clamps a hostile Retry-After to the ceiling (never hangs the worker, CWE-400)', async () => {
    const fetchImpl = routeFetch([{ match: () => true, res: { status: 429, headers: { 'retry-after': '999999999' }, json: {} } }]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    await expect(client.delta('d1')).rejects.toMatchObject({ name: 'Microsoft365ApiError', retryAfter: 300 });
  });

  it('listDrives: a 404 on /me/drive is non-fatal — SharePoint drives are still enumerated', async () => {
    const fetchImpl = routeFetch([
      { match: (u) => u.endsWith('/me/drive'), res: { status: 404, json: { error: 'no_onedrive' } } },
      { match: (u) => u.includes('/sites?search='), res: { status: 200, json: { value: [{ id: 'site1' }] } } },
      { match: (u) => u.includes('/sites/site1/drives'), res: { status: 200, json: { value: [{ id: 'sd1', name: 'Documents' }] } } },
    ]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    const drives = await client.listDrives();
    expect(drives.map((d) => d.id)).toEqual(['sd1']); // OneDrive skipped, SharePoint kept
  });

  it('listDrives: a 403 on one site drive is skipped — other drives still returned', async () => {
    const fetchImpl = routeFetch([
      { match: (u) => u.endsWith('/me/drive'), res: { status: 200, json: { id: 'od1', name: 'OneDrive' } } },
      { match: (u) => u.includes('/sites?search='), res: { status: 200, json: { value: [{ id: 'site1' }, { id: 'site2' }] } } },
      { match: (u) => u.includes('/sites/site1/drives'), res: { status: 403, json: { error: 'forbidden' } } },
      { match: (u) => u.includes('/sites/site2/drives'), res: { status: 200, json: { value: [{ id: 'sd2', name: 'Docs' }] } } },
    ]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    const drives = await client.listDrives();
    expect(drives.map((d) => d.id).sort()).toEqual(['od1', 'sd2']); // site1 skipped, OneDrive + site2 kept
  });

  it('listDrives: a NON-403 error on /me/drive propagates (the swallow is scoped to 403/404)', async () => {
    const fetchImpl = routeFetch([{ match: (u) => u.endsWith('/me/drive'), res: { status: 500, json: { error: 'boom' } } }]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    await expect(client.listDrives()).rejects.toMatchObject({ name: 'Microsoft365ApiError', status: 500 });
  });

  it('downloadContent maps a non-ok status to a typed Microsoft365ApiError', async () => {
    const fetchImpl = routeFetch([{ match: (u) => u.includes('/items/i1/content'), res: { status: 500, json: {} } }]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    await expect(client.downloadContent('d1', 'i1')).rejects.toMatchObject({ name: 'Microsoft365ApiError', status: 500 });
  });

  it('SEC: refuses to follow an OFF-HOST stored deltaLink (SSRF / token-exfil guard)', async () => {
    const fetchImpl = routeFetch([{ match: () => true, res: { status: 200, json: {} } }]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    await expect(client.delta('d1', 'https://evil.example.com/steal?token')).rejects.toMatchObject({
      name: 'Microsoft365ApiError',
    });
  });

  it('SEC: refuses to follow an OFF-HOST @odata.nextLink page', async () => {
    const fetchImpl = routeFetch([
      { match: (u) => u.includes('/root/delta'), res: { status: 200, json: { value: [], '@odata.nextLink': 'https://evil.example.com/page2' } } },
    ]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    await expect(client.delta('d1')).rejects.toMatchObject({ name: 'Microsoft365ApiError' });
  });

  it('listDrives enumerates /me/drive + each connected site drive', async () => {
    const fetchImpl = routeFetch([
      { match: (u) => u.endsWith('/me/drive'), res: { status: 200, json: { id: 'od1', name: 'OneDrive' } } },
      { match: (u) => u.includes('/sites?search=') || u.includes('/sites?$search'), res: { status: 200, json: { value: [{ id: 'site1' }] } } },
      { match: (u) => u.includes('/sites/site1/drives'), res: { status: 200, json: { value: [{ id: 'sd1', name: 'Documents' }] } } },
    ]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    const drives = await client.listDrives();
    expect(drives.map((d) => d.id).sort()).toEqual(['od1', 'sd1']);
  });

  it('downloadContent returns the item bytes as a Buffer', async () => {
    const bytes = new TextEncoder().encode('hello file').buffer;
    const fetchImpl = routeFetch([{ match: (u) => u.includes('/items/i1/content'), res: { status: 200, buffer: bytes } }]);
    const client = createMicrosoft365Client('tok', fetchImpl);
    const buf = await client.downloadContent('d1', 'i1');
    expect(buf.toString('utf-8')).toBe('hello file');
  });
});
