/** ROADMAP-v4 M5 (T1.2) — Zendesk raw-fetch client tests (hermetic: injected fetch). */
import { describe, expect, it, vi } from 'vitest';
import { createZendeskClient } from './zendesk-client.js';
import { ZendeskApiError } from './zendesk-connector.js';

function json(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }
const CFG = { subdomain: 'acme', email: 'a@b.c', apiToken: 'tok' };

describe('zendesk-client (M5 T1.2)', () => {
  it('test_client_uses_basic_auth_and_paginates', async () => {
    const mockFetch = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes('page[size]=100') && !url.includes('after')) return json({ articles: [{ id: 1 }], meta: { has_more: true }, links: { next: `https://acme.zendesk.com/api/v2/help_center/articles.json?after=X` } });
      if (url.includes('after=X')) return json({ articles: [{ id: 2 }], meta: { has_more: false }, links: { next: null } });
      return json({}, 404);
    });
    const ids = await createZendeskClient({ ...CFG, fetchImpl: mockFetch as unknown as typeof fetch }).listArticles();
    expect(ids.map((article) => article.id)).toEqual(['1', '2']); // both pages walked
    const init = mockFetch.mock.calls[0]![1] as RequestInit;
    const auth = (init.headers as Record<string, string>)['Authorization'];
    expect(auth).toBe(`Basic ${Buffer.from('a@b.c/token:tok').toString('base64')}`);
  });
  it('test_get_article_returns_title_and_body', async () => {
    const fetchImpl = vi.fn(async () => json({ article: { title: 'Reset', body: '<p>hi</p>' } })) as unknown as typeof fetch;
    const a = await createZendeskClient({ ...CFG, fetchImpl }).getArticle('7');
    expect(a).toEqual({ title: 'Reset', bodyHtml: '<p>hi</p>' });
  });
  it('test_empty_help_center_terminates', async () => {
    const fetchImpl = vi.fn(async () => json({ articles: [], meta: { has_more: false }, links: { next: null } })) as unknown as typeof fetch;
    expect(await createZendeskClient({ ...CFG, fetchImpl }).listArticles()).toEqual([]);
  });
  it('test_401_invalid_token_throws_ZendeskApiError', async () => {
    const fetchImpl = vi.fn(async () => new Response('auth', { status: 401 })) as unknown as typeof fetch;
    await expect(createZendeskClient({ ...CFG, fetchImpl }).listArticles()).rejects.toMatchObject({ status: 401 });
  });
  it('test_429_maps_to_typed_ZendeskApiError', async () => {
    const fetchImpl = vi.fn(async () => new Response('rate', { status: 429 })) as unknown as typeof fetch;
    await expect(createZendeskClient({ ...CFG, fetchImpl }).listArticles()).rejects.toMatchObject({ status: 429 });
    await expect(createZendeskClient({ ...CFG, fetchImpl }).listArticles()).rejects.toBeInstanceOf(ZendeskApiError);
  });
});
