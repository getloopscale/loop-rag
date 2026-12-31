/**
 * ROADMAP-v4 M3 (T1.2) — Salesforce connector unit tests (hermetic: fake SalesforceClient).
 */
import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import { createSalesforceConnector, parseSalesforceConfig, serializeSalesforceConfig, SalesforceApiError, type SalesforceClient } from './salesforce-connector.js';

async function collect(stream: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of stream) out.push(s);
  return out;
}

function fakeClient(over: Partial<SalesforceClient>): SalesforceClient {
  return {
    queryIds: vi.fn(async () => ({ records: [], maxModstamp: '' })),
    getRecordText: vi.fn(async (id: string) => `text-${id}`),
    ...over,
  };
}

describe('salesforce-connector (M3 T1.2)', () => {
  it('test_discover_queries_ids_and_advances_modstamp', async () => {
    const client = fakeClient({ queryIds: vi.fn(async () => ({ records: [{ id: '001x', modstamp: 'm1' }, { id: '002y', modstamp: 'm2' }], maxModstamp: '2026-07-01T00:00:00Z' })) });
    const conn = createSalesforceConnector(client, { instanceUrl: 'https://acme.my.salesforce.com', object: 'Case' });
    const res = await conn.discover('2026-06-01T00:00:00Z');
    const sources = await collect(res.sources);
    expect(client.queryIds).toHaveBeenCalledWith('2026-06-01T00:00:00Z');
    expect(sources.map((s) => s.externalId)).toEqual(['001x', '002y']);
    expect(res.nextCursor).toBe('2026-07-01T00:00:00Z');
  });

  it('test_discover_empty_run_keeps_prior_cursor', async () => {
    const client = fakeClient({ queryIds: vi.fn(async () => ({ records: [], maxModstamp: '' })) });
    const conn = createSalesforceConnector(client, { instanceUrl: 'https://acme.my.salesforce.com', object: 'Case' });
    const res = await conn.discover('2026-06-01T00:00:00Z');
    expect(res.nextCursor).toBe('2026-06-01T00:00:00Z'); // no new records → cursor unchanged
  });

  it('test_fetch_returns_composed_record_text', async () => {
    const client = fakeClient({ getRecordText: vi.fn(async () => 'Subject: A bug\nDescription: it broke') });
    const conn = createSalesforceConnector(client, { instanceUrl: 'https://acme.my.salesforce.com', object: 'Case' });
    const content = await conn.fetch({ externalId: '001x', name: '001x', mimeType: 'text/plain' });
    expect(content.text).toContain('Subject: A bug');
    expect(client.getRecordText).toHaveBeenCalledWith('001x');
  });

  it('test_parse_salesforce_config_validates_fields', () => {
    const cfg = { refreshToken: 'r', instanceUrl: 'https://x.my.salesforce.com', object: 'Case', fields: ['Subject'] };
    expect(parseSalesforceConfig(JSON.stringify(cfg))).toEqual(cfg);
    expect(() => parseSalesforceConfig('{"instanceUrl":"x","object":"Case","fields":["S"]}')).toThrow(SalesforceApiError); // no refreshToken
    expect(() => parseSalesforceConfig('{"refreshToken":"r","object":"Case","fields":["S"]}')).toThrow(SalesforceApiError); // no instanceUrl
    expect(() => parseSalesforceConfig('{"refreshToken":"r","instanceUrl":"x","object":"Case","fields":[]}')).toThrow(SalesforceApiError); // empty fields
    expect(parseSalesforceConfig(serializeSalesforceConfig(cfg))).toEqual(cfg); // round-trip
  });
});
