/**
 * ROADMAP-v4 M3 (T1.2) — Salesforce raw-fetch client tests (hermetic: injected fetch).
 * Proves internal refresh → SOQL query, the 401 re-refresh, and typed error mapping.
 */
import { describe, expect, it, vi } from 'vitest';

import { createSalesforceClient } from './salesforce-client.js';
import { SalesforceApiError } from './salesforce-connector.js';

const CFG = { instanceUrl: 'https://x.my.salesforce.com', refreshToken: 'rt', clientId: 'cid', clientSecret: 'sec', object: 'Case', fields: ['Subject', 'Description'] };

function tokenResponse(): Response {
  return new Response(JSON.stringify({ access_token: 'at-new', instance_url: CFG.instanceUrl }), { status: 200 });
}
function queryResponse(records: unknown[]): Response {
  return new Response(JSON.stringify({ records }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('salesforce-client (M3 T1.2)', () => {
  it('test_client_refreshes_then_queries', async () => {
    const calls: string[] = [];
    const mockFetch = vi.fn(async (url: string, _init?: RequestInit) => {
      calls.push(url);
      if (url.endsWith('/services/oauth2/token')) return tokenResponse();
      return queryResponse([{ Id: '001x', SystemModstamp: '2026-07-01T00:00:00Z' }]);
    });
    const client = createSalesforceClient({ ...CFG, fetchImpl: mockFetch as unknown as typeof fetch });
    const { ids, maxModstamp } = await client.queryIds('');
    expect(ids).toEqual(['001x']);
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
    const { ids } = await client.queryIds('');
    expect(ids).toEqual(['001x']); // recovered after the re-refresh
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
    await expect(client.queryIds('')).rejects.toMatchObject({ status: 400 });
  });
});
