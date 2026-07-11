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

  it('exposes exactly the 12 providers', () => {
    expect(CONNECTOR_PROVIDERS).toHaveLength(12);
    expect(CONNECTOR_PROVIDERS).toContain('microsoft-365');
  });
});
