/**
 * r4-api-observability T1.1 — API-boundary observability middleware.
 *
 * Wraps every request in ONE OpenTelemetry span (the parent under which lib
 * pipeline spans — R2.4 — nest later) and emits one structured completion log.
 * Observe-only: never alters the response. Registered OUTERMOST (before auth) on
 * `*` so healthz / 401 / 429 are all correlated + traced (ADR D2). The tracer is
 * injected (DIP / test seam); without a registered OTel SDK it is a no-op tracer
 * (zero cost). Request id comes from Hono's native `requestId` middleware
 * (`c.get('requestId')` + `X-Request-Id`).
 */
import { SpanKind, SpanStatusCode, type Tracer } from '@opentelemetry/api';
import type { MiddlewareHandler } from 'hono';

import type { Logger } from '../shared/logger.js';

import { peekPrincipal } from './auth.js';

export interface ObservabilityDeps {
  readonly logger: Logger;
  readonly tracer: Tracer;
}

/**
 * Build the observability middleware. Per request: start a boundary span, run
 * the chain, then (in `finally`) record status/duration/attributes, set ERROR
 * span status on 5xx, end the span, and emit one structured `request` log.
 */
export function observability(deps: ObservabilityDeps): MiddlewareHandler {
  return async (c, next): Promise<void> => {
    // SpanKind.SERVER: this is the root span for an inbound HTTP request (drives
    // RED metrics / service-graph classification once an SDK exporter is wired).
    const span = deps.tracer.startSpan(`HTTP ${c.req.method}`, { kind: SpanKind.SERVER });
    const startedAt = performance.now();
    try {
      await next();
    } finally {
      const durationMs = Math.round((performance.now() - startedAt) * 1000) / 1000;
      const status = c.res.status;
      const requestId = (c.get('requestId') as string | undefined) ?? '';
      // `routePath` is the matched route TEMPLATE (e.g. `/v1/collections/:id`),
      // read after `next()` so the handler route is resolved. Using it for
      // `http.route` keeps cardinality bounded per OTel HTTP semconv (the
      // concrete path with ids belongs on the log's `path` field, not the span).
      const route = c.req.routePath;
      const principal = peekPrincipal(c);

      span.setAttribute('http.request.method', c.req.method);
      span.setAttribute('http.route', route);
      span.setAttribute('http.response.status_code', status);
      if (requestId !== '') span.setAttribute('request.id', requestId);
      if (principal !== undefined) span.setAttribute('workspace.id', principal.workspaceId);
      // OTel SERVER-span convention: only 5xx is an error; 4xx is a client
      // problem, not a server fault, so it leaves the status UNSET.
      if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();

      try {
        deps.logger.info(
          {
            request_id: requestId,
            method: c.req.method,
            route,
            path: c.req.path,
            status,
            duration_ms: durationMs,
            ...(principal !== undefined ? { workspace_id: principal.workspaceId } : {}),
            ...(principal?.userId != null ? { user_id: principal.userId } : {}),
          },
          'request',
        );
      } catch {
        // A logging sink failure MUST NOT crash the request (observe-only).
      }
    }
  };
}
