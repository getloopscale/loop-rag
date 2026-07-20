/**
 * GET /v1/version — build-info probe. Deterministic: build metadata is injected
 * (no env mutation), so the shape + values are asserted without touching process.env.
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { describe, expect, it } from 'vitest';

import { readBuildInfo, registerVersionRoute, type BuildInfo } from './version.js';

const FIXED: BuildInfo = {
  name: 'looprag-api',
  version: 'develop-abc1234',
  git_sha: 'abc1234def',
  built_at: '2026-07-20T09:00:00Z',
  node: 'v20.20.2',
};

describe('GET /v1/version', () => {
  it('returns 200 with the injected build info', async () => {
    const app = new OpenAPIHono();
    registerVersionRoute(app, FIXED);

    const res = await app.request('/v1/version');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(FIXED);
  });

  it('readBuildInfo maps LOOPKNOWLEDGE_* env vars, with fallbacks when unset', () => {
    const withEnv = readBuildInfo({
      LOOPKNOWLEDGE_VERSION: 'v1.2.3',
      LOOPKNOWLEDGE_GIT_SHA: 'deadbeef',
      LOOPKNOWLEDGE_BUILD_TIME: '2026-07-20T00:00:00Z',
    });
    expect(withEnv).toMatchObject({
      name: 'looprag-api',
      version: 'v1.2.3',
      git_sha: 'deadbeef',
      built_at: '2026-07-20T00:00:00Z',
    });
    expect(withEnv.node).toMatch(/^v\d+/);

    const bare = readBuildInfo({});
    expect(bare).toMatchObject({ version: 'dev', git_sha: 'unknown', built_at: 'unknown' });
  });
});
