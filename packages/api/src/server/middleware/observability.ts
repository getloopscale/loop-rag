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
import { SpanStatusCode, type Tracer } from '@opentelemetry/api';
import type { MiddlewareHandler } from 'hono';

import type { Logger } from '../shared/logger.js';

interface PrincipalLike {
  readonly workspaceId?: string;
  readonly userId?: string;
}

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
    const span = deps.tracer.startSpan(`HTTP ${c.req.method}`);
    const startedAt = performance.now();
    try {
      await next();
    } finally {
      const durationMs = Math.round((performance.now() - startedAt) * 1000) / 1000;
      const status = c.res.status;
      const requestId = (c.get('requestId') as string | undefined) ?? '';
      const principal = c.get('principal') as PrincipalLike | undefined;

      span.setAttribute('http.request.method', c.req.method);
      span.setAttribute('http.route', c.req.path);
      span.setAttribute('http.response.status_code', status);
      if (requestId !== '') span.setAttribute('request.id', requestId);
      if (principal?.workspaceId !== undefined) span.setAttribute('workspace.id', principal.workspaceId);
      if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();

      try {
        deps.logger.info(
          {
            request_id: requestId,
            method: c.req.method,
            path: c.req.path,
            status,
            duration_ms: durationMs,
            ...(principal?.workspaceId !== undefined ? { workspace_id: principal.workspaceId } : {}),
            ...(principal?.userId !== undefined ? { user_id: principal.userId } : {}),
          },
          'request',
        );
      } catch {
        // A logging sink failure MUST NOT crash the request (observe-only).
      }
    }
  };
}
