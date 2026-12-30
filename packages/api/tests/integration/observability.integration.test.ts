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

  it('test_http_route_uses_template_not_concrete_path', async () => {
    // OTel cardinality: http.route MUST be the matched template (low-cardinality),
    // never the concrete path with ids. GET an id that the in-memory repo misses
    // → 404, but the boundary span still records the route TEMPLATE.
    const { tracer, spans } = recordingTracer();
    const app = createTestApp({ tracer });
    const res = await app.request('/v1/collections/col_does_not_exist');
    expect(res.status).toBe(404);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.attributes['http.route']).toBe('/v1/collections/:id');
    // the concrete (high-cardinality) path lives only on the response, not the span attr
    expect(spans[0]!.attributes['http.route']).not.toContain('col_does_not_exist');
  });

  it('test_4xx_does_not_set_error_span_status', async () => {
    // OTel SERVER-span convention: a 4xx is a client problem, not a server fault.
    const { tracer, spans } = recordingTracer();
    const app = createTestApp({ tracer });
    const res = await app.request('/v1/collections/col_missing');
    expect(res.status).toBe(404);
    expect(spans[0]!.statusCode).toBeUndefined(); // ERROR NOT set on 4xx
  });

  it('test_throwing_log_sink_does_not_crash_request', async () => {
    // Observe-only invariant: a failing logger sink MUST NOT break the request.
    const throwingLogger: Logger = {
      info: () => {
        throw new Error('sink down');
      },
      warn: () => undefined,
      error: () => undefined,
    };
    const app = createTestApp({ logger: throwingLogger });
    const res = await app.request('/v1/healthz');
    expect(res.status).toBe(200); // request still succeeds despite sink failure
  });

  it('test_noop_default_tracer_does_not_crash', async () => {
    // No injected tracer → trace.getTracer() no-op tracer (zero cost, no SDK).
    const app = createTestApp({}); // no tracer option at all
    const res = await app.request('/v1/healthz');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('test_handler_throw_still_ends_span_and_logs', async () => {
    // The span is ended + the completion log emitted in `finally`, even when the
    // downstream handler throws (mapped to 500 by app.onError).
    const { tracer, spans } = recordingTracer();
    const { logger, logs } = capturingLogger();
    const app = createTestApp({
      tracer,
      logger,
      collectionsRepository: {
        create: () => Promise.reject(new Error('boom')),
        get: () => Promise.resolve(undefined),
        list: () => Promise.resolve([]),
        listPage: () => Promise.resolve({ items: [], next_cursor: null }),
        count: () => Promise.resolve(0),
        update: () => Promise.resolve(undefined),
        delete: () => Promise.resolve(false),
        bumpCacheEpoch: () => Promise.resolve(),
      },
    });
    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    });
    expect(res.status).toBe(500);
    const s = spans.find((sp) => sp.attributes['http.route'] === '/v1/collections');
    expect(s?.ended).toBe(true); // span ended despite the throw
    const reqLog = logs.find((l) => l.msg === 'request' && l.obj['status'] === 500);
    expect(reqLog).toBeDefined(); // completion log still emitted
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
        listPage: () => Promise.resolve({ items: [], next_cursor: null }),
        count: () => Promise.resolve(0),
        update: () => Promise.resolve(undefined),
        delete: () => Promise.resolve(false),
        bumpCacheEpoch: () => Promise.resolve(),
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
