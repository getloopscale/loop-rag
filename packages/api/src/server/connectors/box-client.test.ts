/** ROADMAP-v4 M4 (T1.2) — Box raw-fetch client tests (hermetic: injected fetch). */
import { describe, expect, it, vi } from 'vitest';
import { createBoxClient } from './box-client.js';
import { BoxApiError } from './box-connector.js';

function json(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }

describe('box-client (M4 T1.2)', () => {
  it('test_client_walks_folders_recursively', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/folders/0/items')) return json({ entries: [{ type: 'file', id: 'f1', name: 'a.txt' }, { type: 'folder', id: '99', name: 'sub' }], total_count: 2 });
      if (url.includes('/folders/99/items')) return json({ entries: [{ type: 'file', id: 'f2', name: 'b.md' }], total_count: 1 });
      return json({}, 404);
    }) as unknown as typeof fetch;
    const files = await createBoxClient({ accessToken: 'tok', fetchImpl }).listFiles();
    expect(files.map((f) => f.id).sort()).toEqual(['f1', 'f2']); // root file + subfolder file
  });
  it('test_client_paginates_a_folder_across_offset_pages', async () => {
    // pageLimit=2: folder root returns a FULL page (2), then a short page (1) → 3 files total.
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('offset=0')) return json({ entries: [{ type: 'file', id: 'f1', name: 'a.txt' }, { type: 'file', id: 'f2', name: 'b.txt' }] });
      if (url.includes('offset=2')) return json({ entries: [{ type: 'file', id: 'f3', name: 'c.txt' }] });
      return json({ entries: [] });
    }) as unknown as typeof fetch;
    const files = await createBoxClient({ accessToken: 'tok', fetchImpl, pageLimit: 2 }).listFiles();
    expect(files.map((f) => f.id)).toEqual(['f1', 'f2', 'f3']); // both pages walked
  });

  it('test_download_returns_bytes', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([104, 105]), { status: 200 })) as unknown as typeof fetch;
    const buf = await createBoxClient({ accessToken: 'tok', fetchImpl }).download('f1');
    expect(buf.toString('utf8')).toBe('hi');
  });
  it('test_429_maps_to_typed_BoxApiError', async () => {
    const fetchImpl = vi.fn(async () => new Response('rate', { status: 429 })) as unknown as typeof fetch;
    await expect(createBoxClient({ accessToken: 'tok', fetchImpl }).listFiles()).rejects.toMatchObject({ status: 429 });
    await expect(createBoxClient({ accessToken: 'tok', fetchImpl }).listFiles()).rejects.toBeInstanceOf(BoxApiError);
  });
});
