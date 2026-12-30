/** ROADMAP-v4 M5 (T1.2) — Zendesk connector unit tests (hermetic: fake ZendeskClient). */
import { describe, expect, it, vi } from 'vitest';
import type { SourceRef } from 'looprag-core/connectors';
import { createZendeskConnector, parseZendeskConfig, serializeZendeskConfig, ZendeskApiError, type ZendeskClient } from './zendesk-connector.js';

async function collect(s: AsyncIterable<SourceRef>): Promise<SourceRef[]> { const o: SourceRef[] = []; for await (const x of s) o.push(x); return o; }
function fakeClient(over: Partial<ZendeskClient>): ZendeskClient {
  return { listArticles: vi.fn(async () => []), getArticle: vi.fn(async (id: string) => ({ title: `T-${id}`, bodyHtml: `<p>body-${id}</p>` })), ...over };
}

describe('zendesk-connector (M5 T1.2)', () => {
  it('test_discover_lists_article_ids', async () => {
    const client = fakeClient({ listArticles: vi.fn(async () => [{ id: '1', title: 'T-1', updatedAt: 'u1' }, { id: '2', title: 'T-2', updatedAt: 'u1' }]) });
    const sources = await collect((await createZendeskConnector(client).discover()).sources);
    expect(sources.map((s) => s.externalId)).toEqual(['article:1', 'article:2']);
    expect(sources[0]!.mimeType).toBe('text/html');
  });
  it('test_fetch_returns_article_title_and_body', async () => {
    const client = fakeClient({ getArticle: vi.fn(async () => ({ title: 'How to reset', bodyHtml: '<p>Click <b>reset</b>.</p>' })) });
    const content = await createZendeskConnector(client).fetch({ externalId: 'article:1', name: '1', mimeType: 'text/html' });
    expect(content.text).toContain('Title: How to reset');
    expect(content.text).toContain('reset'); // html body stripped to text
    expect(content.text).not.toContain('<p>');
    expect(client.getArticle).toHaveBeenCalledWith('1'); // prefix stripped
  });
  it('test_fetch_article_with_empty_body', async () => {
    const client = fakeClient({ getArticle: vi.fn(async () => ({ title: 'Empty', bodyHtml: '' })) });
    const content = await createZendeskConnector(client).fetch({ externalId: 'article:9', name: '9', mimeType: 'text/html' });
    expect(content.text).toContain('Title: Empty'); // title still present; empty body tolerated
  });
  it('test_parse_zendesk_config_validates_fields', () => {
    const cfg = { subdomain: 'acme', email: 'a@b.c', apiToken: 't' };
    expect(parseZendeskConfig(JSON.stringify(cfg))).toEqual(cfg);
    expect(() => parseZendeskConfig('{"email":"a","apiToken":"t"}')).toThrow(ZendeskApiError); // no subdomain
    expect(() => parseZendeskConfig('{"subdomain":"a","email":"b","apiToken":""}')).toThrow(ZendeskApiError); // empty token
    expect(parseZendeskConfig(serializeZendeskConfig(cfg))).toEqual(cfg);
  });
});
