import { describe, expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';

describe('Documents resource (T2.2)', () => {
  it('test_create_from_file_sends_formdata (EC-2)', async () => {
    let url = '';
    let body: unknown;
    const fetch: FetchLike = async (u, init) => {
      url = u;
      body = init?.body;
      return new Response(JSON.stringify({ id: 'd1', status: 'pending' }), { status: 202 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const form = new FormData();
    form.append('file', 'raw-bytes');
    const out = await c.documents.createFromFile(form);
    expect(out).toEqual({ id: 'd1', status: 'pending' });
    expect(url).toBe('http://h/v1/documents'); // multipart create route
    expect(body).toBeInstanceOf(FormData); // EC-2: FormData passed through, not JSON
  });

  it('content() and summary() hit the right routes', async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (u) => {
      urls.push(u);
      return new Response(JSON.stringify({ content: 'x', summary: 's', document_id: 'd1' }), { status: 200 });
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    await c.documents.content('d1');
    await c.documents.summary('d1');
    expect(urls).toEqual(['http://h/v1/documents/d1/content', 'http://h/v1/documents/d1/summary']);
  });
});
