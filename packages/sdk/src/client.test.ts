import { describe, expect, it, vi } from 'vitest';

import { RagClient, type FetchLike } from './client.js';
import { NotFoundError, RagConnectionError } from './errors.js';
import { realRetryDeps } from './retry.js';

import pkg from '../package.json' with { type: 'json' };

/** Build a fake fetch that records calls and returns a configured Response. */
function fakeFetch(
  responder: (url: string, init?: RequestInit) => Response | Promise<Response>,
): { fetch: FetchLike; calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    return responder(url, init);
  };
  return { fetch, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('RagClient construction (T1.1)', () => {
  it('test_client_constructs_with_apikey_and_baseurl', () => {
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h/' });
    expect(c.apiKey).toBe('sk-x');
    expect(c.baseURL).toBe('http://h'); // trailing slash trimmed
  });

  it('test_baseurl_is_host_root_no_double_v1 (EC-1)', () => {
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h' });
    const { url } = c.buildRequest('GET', '/v1/collections');
    expect(url).toBe('http://h/v1/collections'); // never /v1/v1
  });

  it('test_client_defaults_fetch_to_global', () => {
    const c = new RagClient({ apiKey: 'sk-x' });
    expect(c.fetch).toBe(globalThis.fetch);
  });

  it('test_package_runtime_dependency_surface_is_exactly_the_core_contract_package', () => {
    // Was `toEqual({})`. Milestone v9-M0 (ADR D2) deliberately ends the zero-dependency
    // property: the SDK's published .d.ts reference 8 `@usetheo/rag/contract/*` subpaths,
    // measured as 10 x TS2307 in a real consumer (E5), so the declaration is mandatory
    // for the package to be typecheckable at all. The anti-creep intent of the original
    // assertion is preserved — and tightened — by pinning the exact expected surface
    // rather than merely bounding its size.
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(['@usetheo/rag']);
  });
});

describe('RagClient.request (T1.3)', () => {
  it('test_request_injects_bearer_auth_header', () => {
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h' });
    const { init } = c.buildRequest('GET', '/v1/collections');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer sk-x');
  });

  it('test_request_joins_baseurl_and_path_and_query', () => {
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h' });
    const { url } = c.buildRequest('GET', '/v1/collections', { query: { limit: 5, cursor: 'c' } });
    expect(url).toBe('http://h/v1/collections?limit=5&cursor=c');
  });

  it('test_request_omits_undefined_query_params (EC-4)', () => {
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h' });
    const { url } = c.buildRequest('GET', '/v1/x', { query: { limit: undefined, cursor: 'c' } });
    expect(url).toBe('http://h/v1/x?cursor=c');
  });

  it('test_request_sends_formdata_without_json_content_type (EC-2)', () => {
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h' });
    const form = new FormData();
    form.append('file', 'data');
    const { init } = c.buildRequest('POST', '/v1/documents', { body: form });
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();
    expect(init.body).toBeInstanceOf(FormData);
  });

  it('test_request_parses_json_on_2xx', async () => {
    const { fetch } = fakeFetch(() => json({ id: 'c1' }));
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h', fetch });
    const out = await c.get<{ id: string }>('/v1/collections/c1');
    expect(out).toEqual({ id: 'c1' });
  });

  it('test_request_throws_typed_error_on_404', async () => {
    const { fetch } = fakeFetch(() => json({ error: 'not_found' }, 404));
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h', fetch });
    await expect(c.get('/v1/collections/nope')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('test_request_wraps_network_failure_as_connection_error', async () => {
    const fetch: FetchLike = () => Promise.reject(new TypeError('network down'));
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h', fetch, maxRetries: 0 });
    await expect(c.get('/v1/x')).rejects.toBeInstanceOf(RagConnectionError);
  });

  it('returns undefined on 204', async () => {
    const { fetch } = fakeFetch(() => new Response(null, { status: 204 }));
    const c = new RagClient({ apiKey: 'sk-x', baseURL: 'http://h', fetch });
    await expect(c.delete('/v1/collections/c1')).resolves.toBeUndefined();
  });
});

describe('retry deps default (smoke)', () => {
  it('exposes real sleep/random', () => {
    expect(typeof realRetryDeps.sleep).toBe('function');
    expect(typeof realRetryDeps.random).toBe('function');
    expect(vi.isMockFunction(realRetryDeps.sleep)).toBe(false);
  });
});
