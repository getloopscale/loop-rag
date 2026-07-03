/**
 * Issue #69 (T1.1) — drift-guard: the generated /v1/openapi.json for the webhook
 * routes MUST match the runtime Zod source-of-truth. Pre-fix the spec documented
 * a non-existent `events`, omitted the required `name`, and the response schema
 * omitted name/collection_pattern/secret.
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';

interface OaSchema {
  type?: string;
  required?: string[];
  properties?: Record<string, unknown>;
}
interface OaOp {
  requestBody?: { content: Record<string, { schema: OaSchema }> };
  responses: Record<string, { content?: Record<string, { schema: OaSchema }> }>;
}
interface OaSpec {
  paths: Record<string, { post?: OaOp; patch?: OaOp; get?: OaOp } | undefined>;
}

async function spec(): Promise<OaSpec> {
  const res = await createApp({}).request('/v1/openapi.json');
  expect(res.status).toBe(200);
  return (await res.json()) as OaSpec;
}

function bodySchema(op: OaOp): OaSchema {
  const rb = op.requestBody;
  if (rb === undefined) throw new Error('no requestBody');
  return rb.content['application/json']!.schema;
}

describe('webhook OpenAPI ↔ runtime schema (issue #69)', () => {
  it('POST /v1/webhook_endpoints request requires `name` and has NO `events`', async () => {
    const post = (await spec()).paths['/v1/webhook_endpoints']?.post;
    expect(post).toBeDefined();
    const s = bodySchema(post!);
    expect(s.required ?? []).toContain('name');
    expect(Object.keys(s.properties ?? {})).toContain('url');
    expect(Object.keys(s.properties ?? {})).not.toContain('events');
  });

  it('PATCH /v1/webhook_endpoints/{id} request is the update schema (no `events`, name optional)', async () => {
    const patch = (await spec()).paths['/v1/webhook_endpoints/{id}']?.patch;
    expect(patch).toBeDefined();
    const props = Object.keys(bodySchema(patch!).properties ?? {});
    expect(props).toEqual(expect.arrayContaining(['name', 'url', 'collection_pattern', 'active']));
    expect(props).not.toContain('events');
    // update fields are all optional
    expect(bodySchema(patch!).required ?? []).not.toContain('name');
  });

  it('the endpoint response schema exposes name/collection_pattern/secret, not `events`', async () => {
    const post = (await spec()).paths['/v1/webhook_endpoints']?.post;
    expect(post).toBeDefined();
    const resp = post!.responses['201']?.content?.['application/json']?.schema;
    const props = Object.keys(resp?.properties ?? {});
    expect(props).toEqual(expect.arrayContaining(['id', 'name', 'url', 'collection_pattern', 'secret']));
    expect(props).not.toContain('events');
  });
});
