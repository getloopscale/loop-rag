/**
 * R4.1.6 T4.1 + T4.2 — `/v1/webhook_endpoints` CRUD + `/v1/webhook_deliveries`
 * audit handlers.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1
 *
 * - POST /v1/webhook_endpoints — create endpoint; returns secret ONCE in body
 * - GET /v1/webhook_endpoints — paginated list (`?limit=&cursor=`); secret hidden
 * - GET /v1/webhook_endpoints/:id — single; 404 if missing; secret hidden
 * - PATCH /v1/webhook_endpoints/:id — partial update; 404 if missing
 * - DELETE /v1/webhook_endpoints/:id — 204; FK cascade auto-removes deliveries
 * - GET /v1/webhook_deliveries — paginated audit log (optional `?endpoint_id`)
 *
 * Mirrors rc.10 collections + rc.13/rc.14 error-classification pattern.
 * Per ROADMAP § Princípios: plain `app.post/get/delete` (the `/openapi.json`
 * migration is in backlog slice `r4-api-openapi-public`).
 */
import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  CreateWebhookEndpointParamsSchema,
  UpdateWebhookEndpointParamsSchema,
} from '@usetheo/rag/contract/webhook';
import type { Context } from 'hono';

import { getPrincipal } from '../middleware/auth.js';
import { jsonErr } from '../shared/handler-errors.js';
import { parseLimit } from '../shared/parse-limit.js';
import type { WebhookEndpointsRepository } from '../store/webhook-endpoints-store.js';

import { readJsonBody } from './_internal/helpers.js';

function notFound(c: Context, id: string): Response {
  return jsonErr(c, 404, { error: 'webhook_endpoint_not_found', id });
}

export function registerWebhookRoutes(
  app: OpenAPIHono,
  repository: WebhookEndpointsRepository,
): void {
  app.post('/v1/webhook_endpoints', async (c) => {
    const body = await readJsonBody<Record<string, unknown>>(c);
    const parsed = CreateWebhookEndpointParamsSchema.safeParse(body);
    if (!parsed.success) {
      return jsonErr(c, 422, {
        error: 'invalid_webhook_endpoint_params',
        details: parsed.error.flatten(),
      });
    }
    const created = await repository.create(getPrincipal(c).workspaceId, parsed.data);
    return c.json(created, 201);
  });

  app.get('/v1/webhook_endpoints', async (c) => {
    const limit = parseLimit(c.req.query('limit'));
    const cursor = c.req.query('cursor') ?? null;
    const page = await repository.list(getPrincipal(c).workspaceId, { limit, cursor });
    return c.json(page, 200);
  });

  app.get('/v1/webhook_endpoints/:id', async (c) => {
    const id = c.req.param('id');
    const endpoint = await repository.getById(getPrincipal(c).workspaceId, id);
    if (endpoint === null) return notFound(c, id);
    return c.json(endpoint, 200);
  });

  app.patch('/v1/webhook_endpoints/:id', async (c) => {
    const id = c.req.param('id');
    const body = await readJsonBody<Record<string, unknown>>(c);
    const parsed = UpdateWebhookEndpointParamsSchema.safeParse(body);
    if (!parsed.success) {
      return jsonErr(c, 422, {
        error: 'invalid_webhook_endpoint_params',
        details: parsed.error.flatten(),
      });
    }
    const updated = await repository.update(getPrincipal(c).workspaceId, id, parsed.data);
    if (updated === null) return notFound(c, id);
    return c.json(updated, 200);
  });

  app.delete('/v1/webhook_endpoints/:id', async (c) => {
    const id = c.req.param('id');
    const ok = await repository.delete(getPrincipal(c).workspaceId, id);
    if (!ok) return notFound(c, id);
    return c.body(null, 204);
  });

  // T4.2 — audit endpoint (read-only).
  app.get('/v1/webhook_deliveries', async (c) => {
    const limit = parseLimit(c.req.query('limit'));
    const cursor = c.req.query('cursor') ?? null;
    const endpointId = c.req.query('endpoint_id');
    const opts: Parameters<typeof repository.listDeliveries>[1] = { limit, cursor };
    if (endpointId !== undefined) opts.endpoint_id = endpointId;
    const page = await repository.listDeliveries(getPrincipal(c).workspaceId, opts);
    return c.json(page, 200);
  });
}
