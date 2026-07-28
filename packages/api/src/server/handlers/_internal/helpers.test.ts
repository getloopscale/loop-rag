/**
 * #104 T0.1 — reingestMetadata clears the server-authoritative `ocr_gap` so a re-ingest
 * (raw / url / file) never keeps a stale scanned-PDF flag; the ingest re-derives it.
 */
import { BreakerOpenError } from 'looprag/resilience';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { mapDomainErrorToResponse, reingestMetadata } from './helpers.js';

describe('reingestMetadata (#104 stale-flag-clear)', () => {
  it('strips a stale ocr_gap (and still strips job_id, preserves other keys)', () => {
    const next = reingestMetadata({ ocr_gap: true, job_id: 'j1', keep: 'me' }, { keep: 'updated' });
    expect(next['ocr_gap']).toBeUndefined();
    expect(next['job_id']).toBeUndefined();
    expect(next['keep']).toBe('updated');
  });

  it('is a no-op for a document without ocr_gap', () => {
    const next = reingestMetadata({ a: 1 }, { b: 2 });
    expect(next).toMatchObject({ a: 1, b: 2 });
    expect('ocr_gap' in next).toBe(false);
  });
});

/**
 * v9-M3 review F-api-5 — `Retry-After` must follow the CONFIGURED cooldown.
 *
 * It was hardcoded to `30` while `LOOPKNOWLEDGE_BREAKER_HALF_OPEN_MS` is env-overridable. An
 * operator who shortens the cooldown gets clients that wait too long (wasted capacity);
 * one who lengthens it gets clients retrying INTO a still-open circuit — amplifying
 * exactly the load the breaker exists to shed.
 */
describe('mapDomainErrorToResponse — Retry-After on a shed call (review F-api-5)', () => {
  /** Run the mapper inside a real Hono context so the Response is the real one. */
  async function mapped(err: unknown): Promise<Response> {
    const app = new Hono();
    app.get('/x', (c) => mapDomainErrorToResponse(c, err) ?? c.body(null, 500));
    return app.request('/x');
  }

  it('derives Retry-After from the cooldown the circuit was configured with', async () => {
    const res = await mapped(new BreakerOpenError('openai', 'open', 90));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('90');
  });

  it('falls back to a documented default when the error carries no cooldown', async () => {
    // Negative case: a `BreakerOpenError` raised by something other than the cockatiel
    // adapter (a test double, a future adapter) must still produce a usable header
    // rather than `Retry-After: undefined`.
    const res = await mapped(new BreakerOpenError('openai', 'open'));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
  });
});
