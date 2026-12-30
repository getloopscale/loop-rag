/**
 * ROADMAP-v4 M3 (T1.2) — Salesforce raw-fetch client tests (hermetic: injected fetch).
 * Proves internal refresh → SOQL query, the 401 re-refresh, and typed error mapping.
 */
import { describe, expect, it, vi } from 'vitest';

import { createSalesforceClient, isSalesforceUrl } from './salesforce-client.js';
import { SalesforceApiError } from './salesforce-connector.js';

const CFG = { instanceUrl: 'https://x.my.salesforce.com', refreshToken: 'rt', clientId: 'cid', clientSecret: 'sec', object: 'Case', fields: ['Subject', 'Description'] };

function tokenResponse(): Response {
  return new Response(JSON.stringify({ access_token: 'at-new', instance_url: CFG.instanceUrl }), { status: 200 });
}
function queryResponse(records: unknown[]): Response {
  return new Response(JSON.stringify({ records }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('the address of a Salesforce connection', () => {
  it.each([
    'https://evil.example', 'http://x.my.salesforce.com', 'https://x.my.salesforce.com.evil.example', 'https://evilsalesforce.com',
    'https://x.my.salesforce.com@evil.example', 'https://evil.example/?a=.salesforce.com', 'https://evil.example#.salesforce.com',
    'https://x.my.salesforce.com:8443', 'http://169.254.169.254', 'not an address',
  ])('sends no secret to %s', async (instanceUrl) => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('{}')));
    expect(isSalesforceUrl(instanceUrl)).toBe(false);
    expect(() => createSalesforceClient({ ...CFG, instanceUrl, fetchImpl: fetchImpl as unknown as typeof fetch })).toThrow(SalesforceApiError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['https://x.my.salesforce.com', 'https://na1.salesforce.com/', 'https://x--test.sandbox.my.salesforce.com'])('takes %s', (instanceUrl) => {
    expect(isSalesforceUrl(instanceUrl)).toBe(true);
  });
});

describe('salesforce-client (M3 T1.2)', () => {
  it('test_client_refreshes_then_queries', async () => {
    const calls: string[] = [];
    const mockFetch = vi.fn(async (url: string, _init?: RequestInit) => {
      calls.push(url);
      if (url.endsWith('/services/oauth2/token')) return tokenResponse();
      return queryResponse([{ Id: '001x', SystemModstamp: '2026-07-01T00:00:00Z' }]);
    });
    const client = createSalesforceClient({ ...CFG, fetchImpl: mockFetch as unknown as typeof fetch });
    const { records, maxModstamp } = await client.queryIds('');
    expect(records.map((record) => record.id)).toEqual(['001x']);
    expect(maxModstamp).toBe('2026-07-01T00:00:00Z');
    expect(calls[0]).toContain('/services/oauth2/token'); // refresh precedes the query
    expect(calls[1]).toContain('/services/data/');
    const queryInit = mockFetch.mock.calls[1]![1] as RequestInit;
    expect((queryInit.headers as Record<string, string>)['Authorization']).toBe('Bearer at-new');
  });

  it('test_401_triggers_one_re_refresh', async () => {
    let queryHits = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/services/oauth2/token')) return tokenResponse();
      queryHits += 1;
      if (queryHits === 1) return new Response('expired', { status: 401 }); // first query 401 → re-refresh
      return queryResponse([{ Id: '001x', SystemModstamp: '2026-07-02T00:00:00Z' }]);
    }) as unknown as typeof fetch;
    const client = createSalesforceClient({ ...CFG, fetchImpl });
    const { records } = await client.queryIds('');
    expect(records.map((record) => record.id)).toEqual(['001x']); // recovered after the re-refresh
    expect(queryHits).toBe(2);
  });

  it('test_getRecordText_composes_fields', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/services/oauth2/token')) return tokenResponse();
      return queryResponse([{ Subject: 'A bug', Description: 'it broke' }]);
    }) as unknown as typeof fetch;
    const client = createSalesforceClient({ ...CFG, fetchImpl });
    const text = await client.getRecordText('001x');
    expect(text).toContain('Subject: A bug');
    expect(text).toContain('Description: it broke');
  });

  it('test_403_maps_to_typed_SalesforceApiError', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/services/oauth2/token')) return tokenResponse();
      return new Response('forbidden', { status: 403 });
    }) as unknown as typeof fetch;
    const client = createSalesforceClient({ ...CFG, fetchImpl });
    await expect(client.queryIds('')).rejects.toMatchObject({ status: 403 });
    await expect(client.queryIds('')).rejects.toBeInstanceOf(SalesforceApiError);
  });

  it('test_invalid_grant_refresh_maps_to_typed_error', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) as unknown as typeof fetch;
    const client = createSalesforceClient({ ...CFG, fetchImpl });
    await expect(client.queryIds('')).rejects.toMatchObject({ status: 401 });
  });

  it('test_sustained_401_after_refresh_throws_no_loop', async () => {
    // Both queries 401 → re-refresh once → still 401 → throw (no infinite loop).
    let queryHits = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/services/oauth2/token')) return tokenResponse();
      queryHits += 1;
      return new Response('expired', { status: 401 });
    }) as unknown as typeof fetch;
    const client = createSalesforceClient({ ...CFG, fetchImpl });
    await expect(client.queryIds('')).rejects.toMatchObject({ status: 401 });
    expect(queryHits).toBe(2); // exactly one retry, then it throws
  });

  it('test_malformed_cursor_is_not_interpolated_into_soql', async () => {
    // A non-ISO cursor (or injection attempt) must NOT reach the WHERE clause — full scan instead.
    let querUrl = '';
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/services/oauth2/token')) return tokenResponse();
      querUrl = url;
      return queryResponse([]);
    }) as unknown as typeof fetch;
    const client = createSalesforceClient({ ...CFG, fetchImpl });
    await client.queryIds("2026-07-01T00:00:00Z' OR '1'='1");
    const soql = decodeURIComponent(querUrl.split('q=')[1] ?? '');
    expect(soql).not.toContain("OR '1'='1"); // injection payload dropped
    expect(soql).not.toContain('WHERE'); // malformed cursor → no WHERE (full scan)
  });

  it('test_getRecordText_json_stringifies_nested_object_field', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/services/oauth2/token')) return tokenResponse();
      return queryResponse([{ Subject: 'Case', Description: { attributes: { type: 'Contact' }, Name: 'John' } }]);
    }) as unknown as typeof fetch;
    const client = createSalesforceClient({ ...CFG, fetchImpl });
    const text = await client.getRecordText('001x');
    expect(text).toContain('"Name":"John"'); // nested object JSON-stringified, not [object Object]
    expect(text).not.toContain('[object Object]');
  });

  it('reads every page of a long list, and only from the address of the organisation', async () => {
    const pages = (next: string) => vi.fn(async (url: string) => {
      if (url.endsWith('/services/oauth2/token')) return tokenResponse();
      const body = url.endsWith('/query/01g-2000')
        ? { records: [{ Id: '002y', SystemModstamp: 'm2' }], done: true }
        : { records: [{ Id: '001x', SystemModstamp: 'm1' }], done: false, nextRecordsUrl: next };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const good = createSalesforceClient({ ...CFG, fetchImpl: pages('/services/data/v59.0/query/01g-2000') });
    expect(await good.queryIds('')).toEqual({ records: [{ id: '001x', modstamp: 'm1' }, { id: '002y', modstamp: 'm2' }], maxModstamp: 'm2' });
    const elsewhere = createSalesforceClient({ ...CFG, fetchImpl: pages('https://example.org/query/01g-2000') });
    await expect(elsewhere.queryIds('')).rejects.toBeInstanceOf(SalesforceApiError);
  });
});
