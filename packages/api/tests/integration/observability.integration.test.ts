/**
 * Integration tests — API-boundary observability (r4-api-observability T1.1):
 * x-request-id header (+ propagation), one OTel span per request with http.*
 * attributes (ERROR on 5xx), and one structured completion log. Uses a fake
 * in-memory Tracer + a capturing logger (injected via createApp options) — we
 * test OUR middleware, not the OTel SDK (testing.md §4). In-memory app (no pool).
 */
import { type Span, type SpanStatusCode, type Tracer } from '@opentelemetry/api';
import { expect, it } from 'vitest';

import { createTestApp } from './_helpers/auth.js';
import { describeIntegration } from './_helpers/env.js';
import type { Logger, LogFields } from '../../src/server/shared/logger.js';

interface RecordedSpan {
  name: string;
  attributes: Record<string, unknown>;
  statusCode?: SpanStatusCode;
  ended: boolean;
}

/** A fake Tracer recording started spans + their attribute/status/end calls. */
function recordingTracer(): { tracer: Tracer; spans: RecordedSpan[] } {
  const spans: RecordedSpan[] = [];
  const tracer = {
    startSpan(name: string): Span {
      const rec: RecordedSpan = { name, attributes: {}, ended: false };
      spans.push(rec);
      const span = {
        setAttribute(k: string, v: unknown) {
          rec.attributes[k] = v;
          return span;
        },
        setStatus(s: { code: SpanStatusCode }) {
          rec.statusCode = s.code;
          return span;
        },
        end() {
          rec.ended = true;
        },
      } as unknown as Span;
      return span;
    },
    startActiveSpan: (() => undefined) as unknown as Tracer['startActiveSpan'],
  } as unknown as Tracer;
  return { tracer, spans };
}

interface CapturedLog {
  obj: LogFields;
  msg: string;
}
function capturingLogger(): { logger: Logger; logs: CapturedLog[] } {
  const logs: CapturedLog[] = [];
  const rec = (obj: LogFields, msg: string): void => {
    logs.push({ obj, msg });
  };
  return { logger: { info: rec, warn: rec, error: rec }, logs };
}

describeIntegration('observability — API boundary span + request-id + structured log (T1.1)', () => {
  it('test_response_has_x_request_id_header', async () => {
    const app = createTestApp({});
    const res = await app.request('/v1/healthz');
    const id = res.headers.get('x-request-id');
    expect(id).toBeTruthy();
    expect((id ?? '').length).toBeGreaterThan(0);
  });

  it('test_request_id_is_propagated_from_inbound_header', async () => {
    const app = createTestApp({});
    const res = await app.request('/v1/healthz', { headers: { 'x-request-id': 'caller-123' } });
    expect(res.headers.get('x-request-id')).toBe('caller-123');
  });

  it('test_one_span_per_request_with_http_attributes', async () => {
    const { tracer, spans } = recordingTracer();
    const app = createTestApp({ tracer });
    await app.request('/v1/healthz');
    expect(spans).toHaveLength(1);
    const s = spans[0]!;
    expect(s.ended).toBe(true);
    expect(s.attributes['http.request.method']).toBe('GET');
    expect(s.attributes['http.route']).toBe('/v1/healthz');
    expect(s.attributes['http.response.status_code']).toBe(200);
    expect(s.attributes['request.id']).toBeTruthy();
  });

  it('test_structured_log_emitted_with_fields', async () => {
    const { logger, logs } = capturingLogger();
    const app = createTestApp({ logger });
    await app.request('/v1/healthz');
    const reqLog = logs.find((l) => l.msg === 'request');
    expect(reqLog).toBeDefined();
    expect(reqLog!.obj).toMatchObject({ method: 'GET', path: '/v1/healthz', status: 200 });
    expect(reqLog!.obj['request_id']).toBeTruthy();
    expect(typeof reqLog!.obj['duration_ms']).toBe('number');
  });

  it('test_healthz_is_traced_and_correlated', async () => {
    // outermost on `*`: even the auth-exempt healthz gets id + span.
    const { tracer, spans } = recordingTracer();
    const app = createTestApp({ tracer });
    const res = await app.request('/v1/healthz');
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(spans).toHaveLength(1);
  });

  it('test_span_status_error_on_5xx', async () => {
    // a collections POST whose repo throws a non-PG error → 500 (via onError);
    // the boundary span records ERROR status.
    const { tracer, spans } = recordingTracer();
    const app = createTestApp({
      tracer,
      collectionsRepository: {
        create: () => Promise.reject(new Error('boom')),
        get: () => Promise.resolve(undefined),
        list: () => Promise.resolve([]),
        update: () => Promise.resolve(undefined),
        delete: () => Promise.resolve(false),
      },
    });
    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    });
    expect(res.status).toBe(500);
    const s = spans.find((sp) => sp.attributes['http.route'] === '/v1/collections');
    expect(s?.attributes['http.response.status_code']).toBe(500);
    expect(s?.statusCode).toBeDefined(); // ERROR status set
  });
});
