/**
 * M21 T1.1 — ConnectParams discriminated union (per-provider typed credential shape).
 */
import { describe, expect, it } from 'vitest';

import { CONNECTOR_PROVIDERS, ConnectParamsSchema } from './connect-params.js';

describe('ConnectParamsSchema', () => {
  it('accepts a valid dropbox (OAuth refresh) connect', () => {
    const r = ConnectParamsSchema.safeParse({ provider: 'dropbox', collection_id: 'c1', refresh_token: 'r' });
    expect(r.success).toBe(true);
  });

  it('rejects an OAuth provider missing refresh_token', () => {
    const r = ConnectParamsSchema.safeParse({ provider: 'dropbox', collection_id: 'c1' });
    expect(r.success).toBe(false);
  });

  it('accepts s3 static credentials', () => {
    const r = ConnectParamsSchema.safeParse({
      provider: 's3',
      collection_id: 'c1',
      access_key_id: 'AKIA',
      secret_access_key: 'secret',
      region: 'us-east-1',
      bucket: 'b',
    });
    expect(r.success).toBe(true);
  });

  it('accepts github with a repo list', () => {
    const r = ConnectParamsSchema.safeParse({ provider: 'github', collection_id: 'c1', token: 't', repos: ['o/r'] });
    expect(r.success).toBe(true);
  });

  it('accepts salesforce with instance_url + object + fields (matches the server ConnectBody)', () => {
    const r = ConnectParamsSchema.safeParse({
      provider: 'salesforce',
      collection_id: 'c1',
      refresh_token: 'r',
      instance_url: 'https://my.salesforce.com',
      object: 'Account',
      fields: ['Name', 'Industry'],
    });
    expect(r.success).toBe(true);
  });

  it('rejects salesforce missing instance_url/object/fields', () => {
    const r = ConnectParamsSchema.safeParse({ provider: 'salesforce', collection_id: 'c1', refresh_token: 'r' });
    expect(r.success).toBe(false);
  });

  it('accepts zendesk Basic auth (subdomain + email + api_token, NOT refresh_token)', () => {
    const r = ConnectParamsSchema.safeParse({
      provider: 'zendesk',
      collection_id: 'c1',
      subdomain: 'acme',
      email: 'agent@acme.com',
      api_token: 'tok',
    });
    expect(r.success).toBe(true);
  });

  it('rejects zendesk with a refresh_token but missing subdomain/email/api_token', () => {
    const r = ConnectParamsSchema.safeParse({ provider: 'zendesk', collection_id: 'c1', refresh_token: 'r' });
    expect(r.success).toBe(false);
  });

  it('rejects an unknown provider', () => {
    const r = ConnectParamsSchema.safeParse({ provider: 'ftp', collection_id: 'c1' });
    expect(r.success).toBe(false);
  });

  it('exposes one connect-params arm for every provider, with no duplicates', () => {
    // Was `toHaveLength(12)`. v9-M0 (ADR D5) deliberately widens the enum to include
    // `confluence` + `jira`, which were already served over HTTP. A frozen count is a
    // maintenance tax that says nothing about correctness — every additive change
    // breaks it. Replaced by the invariant that actually matters and that a future
    // provider cannot silently violate: the enum and the discriminated union agree.
    const armProviders = ConnectParamsSchema.options.map((o) => o.shape.provider.value).sort();

    expect([...CONNECTOR_PROVIDERS].sort()).toEqual(armProviders);
    expect(new Set(CONNECTOR_PROVIDERS).size).toBe(CONNECTOR_PROVIDERS.length);
    expect(CONNECTOR_PROVIDERS).toContain('microsoft-365');
  });
});
