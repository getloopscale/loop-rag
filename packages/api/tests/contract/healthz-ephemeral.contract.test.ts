/**
 * v9-M1 T2.2 — the readiness contract over the real Hono app, in-process.
 *
 * Runs with NO Postgres and NO spawned server, which is the direct beneficiary of the
 * ADR 0008 D1 placement decision: the boot guard lives at the process entrypoint, so
 * `createApp()` keeps working pool-less for the 211 call sites that pass no options.
 *
 * Row 1 below is the regression pin for that path: if it ever turns 503, D1's whole
 * placement argument has been violated and 144 contract tests are about to break.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';

describe('GET /v1/healthz/ready (readiness contract)', () => {
  it('reports 200 ready/skipped when createApp is given nothing (test-double default)', async () => {
    const res = await createApp().request('/v1/healthz/ready');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ready', checks: { db: 'skipped' } });
  });

  it('reports 200 ready/ok with a resolving dbProbe', async () => {
    const res = await createApp({ dbProbe: () => Promise.resolve() }).request(
      '/v1/healthz/ready',
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ready', checks: { db: 'ok' } });
  });

  it('reports 503 not_ready/fail with a rejecting dbProbe', async () => {
    const res = await createApp({
      dbProbe: () => Promise.reject(new Error('ECONNREFUSED')),
    }).request('/v1/healthz/ready');

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not_ready', checks: { db: 'fail' } });
  });

  it('reports 503 not_ready/ephemeral when createApp is given ephemeral: true', async () => {
    const res = await createApp({ ephemeral: true }).request('/v1/healthz/ready');

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not_ready', checks: { db: 'ephemeral' } });
  });

  it('prefers ephemeral over an injected, healthy db probe', async () => {
    const dbProbe = vi.fn<() => Promise<void>>(() => Promise.resolve());

    const res = await createApp({ dbProbe, ephemeral: true }).request('/v1/healthz/ready');

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not_ready', checks: { db: 'ephemeral' } });
    expect(dbProbe).not.toHaveBeenCalled();
  });

  it('treats ephemeral: false exactly like omitting it (EC-5)', async () => {
    // Pins the tri-state. A future refactor to `if (ephemeral !== undefined)` would
    // silently turn every explicit-false caller into a 503.
    const res = await createApp({ ephemeral: false }).request('/v1/healthz/ready');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ready', checks: { db: 'skipped' } });
  });

  it('keeps GET /v1/healthz at 200 while the app is ephemeral', async () => {
    const res = await createApp({ ephemeral: true }).request('/v1/healthz');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});

describe('dead-tooling excision (v9-M1 T3.2)', () => {
  it('has no orphaned smoke script — the guard made its no-DB boot impossible', () => {
    // scripts/smoke.sh booted the server with NO database and asserted a 201, a workflow
    // ADR 0008 D1 makes impossible. Zero callers; its single assertion is covered twice
    // by suites that DO run (collections.contract.test.ts + the s001 dogfood scenario).
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(Object.keys(pkg.scripts)).not.toContain('smoke');
    expect(existsSync(fileURLToPath(new URL('../../scripts/smoke.sh', import.meta.url)))).toBe(
      false,
    );
  });
});

describe('published OpenAPI contract', () => {
  it('lists all four db verdicts on the readiness response schema', async () => {
    const res = await createApp().request('/v1/openapi.json');
    expect(res.status).toBe(200);

    const spec = (await res.json()) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const serialized = JSON.stringify(spec.paths['/v1/healthz/ready']);

    for (const verdict of ['ok', 'fail', 'skipped', 'ephemeral']) {
      expect(serialized).toContain(`"${verdict}"`);
    }
  });
});
