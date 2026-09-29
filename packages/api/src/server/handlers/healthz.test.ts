/**
 * Two-tier health handlers. Liveness (/v1/healthz) is unconditional; readiness
 * (/v1/healthz/ready) reflects the injected DB probe — covered on the happy path,
 * the negative path (probe rejects), the timeout edge, and in-memory mode.
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerHealthzRoute, registerReadyzRoute } from './healthz.js';

describe('GET /v1/healthz (liveness)', () => {
  it('returns 200 { status: ok } unconditionally', async () => {
    const app = new OpenAPIHono();
    registerHealthzRoute(app);
    const res = await app.request('/v1/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});

describe('GET /v1/healthz/ready (readiness)', () => {
  afterEach(() => vi.useRealTimers());

  it('returns 200 ready when the db probe resolves', async () => {
    const app = new OpenAPIHono();
    registerReadyzRoute(app, () => Promise.resolve());
    const res = await app.request('/v1/healthz/ready');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ready', checks: { db: 'ok' } });
  });

  it('returns 503 not_ready when the db probe rejects', async () => {
    const app = new OpenAPIHono();
    registerReadyzRoute(app, () => Promise.reject(new Error('ECONNREFUSED')));
    const res = await app.request('/v1/healthz/ready');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not_ready', checks: { db: 'fail' } });
  });

  // Issue #235 — the handler used to map every probe error to db:'fail' inside a bare
  // `catch {}`. A readiness answer of 503 with no log line hid a WorkspaceScopeError for six
  // weeks; the error it maps must reach the log, with enough to name the cause.
  it('logs the error it maps to db:fail', async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const app = new OpenAPIHono();
    const cause = new Error('pool.connect() attempted with no workspace scope');
    cause.name = 'WorkspaceScopeError';
    registerReadyzRoute(app, () => Promise.reject(cause), false, logger);

    const res = await app.request('/v1/healthz/ready');

    expect(res.status).toBe(503);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      {
        check: 'db',
        error_name: 'WorkspaceScopeError',
        error_message: 'pool.connect() attempted with no workspace scope',
      },
      'readiness_probe_failed',
    );
  });

  it('does not log when the db probe resolves', async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const app = new OpenAPIHono();
    registerReadyzRoute(app, () => Promise.resolve(), false, logger);

    await app.request('/v1/healthz/ready');

    expect(logger.error).not.toHaveBeenCalled();
  });

  it('returns 503 when the db probe hangs past the 2s timeout', async () => {
    vi.useFakeTimers();
    const app = new OpenAPIHono();
    registerReadyzRoute(app, () => new Promise<void>(() => undefined)); // never settles
    const resPromise = app.request('/v1/healthz/ready');
    await vi.advanceTimersByTimeAsync(2_000);
    const res = await resPromise;
    expect(res.status).toBe(503);
  });

  it('returns 200 ready with db:skipped when no probe is wired (in-memory mode)', async () => {
    const app = new OpenAPIHono();
    registerReadyzRoute(app); // no probe
    const res = await app.request('/v1/healthz/ready');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ready', checks: { db: 'skipped' } });
  });
});

/**
 * v9-M1 T2.1 — ephemeral mode is PERMANENT incapacity, not a transient outage, so
 * readiness must say so (ADR 0008 D5). The pool-less `skipped` path is a TEST DOUBLE
 * and keeps answering 200 — conflating the two would either break 144 contract tests
 * or re-open the silent-data-loss path.
 */
describe('GET /v1/healthz/ready (ephemeral mode)', () => {
  it('returns 503 not_ready with db:ephemeral when the ephemeral flag is set', async () => {
    const app = new OpenAPIHono();
    registerReadyzRoute(app, undefined, true);
    const res = await app.request('/v1/healthz/ready');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not_ready', checks: { db: 'ephemeral' } });
  });

  it('lets ephemeral win over a healthy db probe, without invoking the probe', async () => {
    const probe = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const app = new OpenAPIHono();
    registerReadyzRoute(app, probe, true);

    const res = await app.request('/v1/healthz/ready');

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not_ready', checks: { db: 'ephemeral' } });
    // The early return must short-circuit BEFORE the Promise.race is constructed, so no
    // orphaned 2s timer and no unawaited probe promise are left behind.
    expect(probe).not.toHaveBeenCalled();
  });

  it('still returns 200 skipped when there is no probe and ephemeral is false', async () => {
    const app = new OpenAPIHono();
    registerReadyzRoute(app, undefined, false);
    const res = await app.request('/v1/healthz/ready');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ready', checks: { db: 'skipped' } });
  });

  it('keeps liveness at 200 while the process is ephemeral', async () => {
    const app = new OpenAPIHono();
    registerHealthzRoute(app);
    registerReadyzRoute(app, undefined, true);
    const res = await app.request('/v1/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});
