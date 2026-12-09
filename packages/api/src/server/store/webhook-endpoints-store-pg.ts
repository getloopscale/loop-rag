/**
 * R4.1.6 T2.2 — Postgres-backed WebhookEndpointsRepository (Drizzle).
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1
 *
 * Mirror of `collections-store-pg.ts` (rc.10) pattern adapted for webhook
 * domain. DIP wiring: injected by `createApp({pool})` in `server/app.ts`
 * when a `pg.Pool` is present; otherwise the in-memory sibling (T2.1) is
 * used.
 *
 * Tables consumed (DDL pre-provisioned R0.2):
 * - webhook_endpoints (8 columns; secret NOT NULL — server-generated)
 * - webhook_deliveries (9 columns; FK ON DELETE CASCADE)
 *
 * Pagination: cursor = last id in page, id-sorted ascending. Mirrors the
 * in-memory `paginate` helper's contract so both implementations honor
 * the same external behavior.
 *
 * Per ADR D1: secret returned ONCE via `create`; `getById` + `list` redact
 * to `null`; `getInternalById` + `listActive` expose for the delivery
 * worker (T3.1).
 */
import { randomBytes } from 'node:crypto';

import { createId } from '@paralleldrive/cuid2';
import { and, asc, eq, gt, isNull, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { webhook_deliveries, webhook_endpoints } from 'looprag-core/vectorstore';
import type { Pool } from 'pg';

import type {
  CreateWebhookEndpointInput,
  CreateWebhookEndpointResult,
  ListActiveFilter,
  MarkFailedInput,
  PaginatedList,
  RecordDeliveryInput,
  UpdateWebhookEndpointInput,
  WebhookDeliveryRecord,
  WebhookEndpointInternal,
  WebhookEndpointPublic,
  WebhookEndpointsRepository,
} from './webhook-endpoints-store.js';

const ID_PREFIX = 'wh_';
const DELIVERY_ID_PREFIX = 'whd_';
const DEFAULT_PAGE_LIMIT = 50;

type EndpointRow = typeof webhook_endpoints.$inferSelect;
type DeliveryRow = typeof webhook_deliveries.$inferSelect;

function generateSecret(): string {
  return randomBytes(24).toString('base64url');
}

function mapToInternal(row: EndpointRow): WebhookEndpointInternal {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name,
    url: row.url,
    collection_pattern: row.collection_pattern,
    active: row.active,
    secret: row.secret,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function mapToPublic(row: EndpointRow): WebhookEndpointPublic {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    collection_pattern: row.collection_pattern,
    active: row.active,
    secret: null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function mapDeliveryRow(row: DeliveryRow): WebhookDeliveryRecord {
  return {
    id: row.id,
    endpoint_id: row.endpoint_id,
    event_type: row.event_type,
    payload: row.payload as Record<string, unknown>,
    attempt_count: row.attempt_count,
    delivered_at: row.delivered_at?.toISOString() ?? null,
    failed_at: row.failed_at?.toISOString() ?? null,
    next_retry_at: row.next_retry_at?.toISOString() ?? null,
    enqueued_at: row.enqueued_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
  };
}

export function createPostgresWebhookEndpointsRepository(pool: Pool): WebhookEndpointsRepository {
  const db = drizzle(pool);

  return {
    async create(workspaceId: string, input: CreateWebhookEndpointInput): Promise<CreateWebhookEndpointResult> {
      const id = `${ID_PREFIX}${createId()}`;
      const secret = generateSecret();
      const [row] = await db
        .insert(webhook_endpoints)
        .values({
          id,
          workspace_id: workspaceId,
          name: input.name,
          url: input.url,
          collection_pattern: input.collection_pattern ?? null,
          active: input.active ?? true,
          secret,
        })
        .returning();
      if (row === undefined) {
        throw new Error('PostgresWebhookEndpointsRepository.create: INSERT returned no row');
      }
      return {
        id: row.id,
        name: row.name,
        url: row.url,
        collection_pattern: row.collection_pattern,
        active: row.active,
        secret: row.secret,
        created_at: row.created_at.toISOString(),
        updated_at: row.updated_at.toISOString(),
      };
    },

    async getById(workspaceId, id) {
      const rows = await db
        .select()
        .from(webhook_endpoints)
        .where(and(eq(webhook_endpoints.id, id), eq(webhook_endpoints.workspace_id, workspaceId)))
        .limit(1);
      return rows[0] === undefined ? null : mapToPublic(rows[0]);
    },

    async getInternalById(id) {
      // Worker-internal: resolves a delivery's endpoint (already workspace-
      // scoped via listActive at enqueue time). Not HTTP-addressable.
      const rows = await db
        .select()
        .from(webhook_endpoints)
        .where(eq(webhook_endpoints.id, id))
        .limit(1);
      return rows[0] === undefined ? null : mapToInternal(rows[0]);
    },

    async list(workspaceId, opts) {
      const limit = opts?.limit ?? DEFAULT_PAGE_LIMIT;
      const cursor = opts?.cursor ?? null;
      const where =
        cursor === null
          ? eq(webhook_endpoints.workspace_id, workspaceId)
          : and(eq(webhook_endpoints.workspace_id, workspaceId), gt(webhook_endpoints.id, cursor));
      const rows = await db
        .select()
        .from(webhook_endpoints)
        .where(where)
        .orderBy(asc(webhook_endpoints.id))
        .limit(limit);
      const items = rows.map(mapToPublic);
      const next_cursor =
        items.length === limit ? (items[items.length - 1]?.id ?? null) : null;
      return { items, next_cursor };
    },

    async listActive(workspaceId: string, _unusedFilter?: ListActiveFilter): Promise<readonly WebhookEndpointInternal[]> {
      void _unusedFilter; // v1: EC-13 — collection_pattern NOT consulted; arg preserved for interface compat
      // v1: collection_pattern persisted but NOT consulted (EC-13 DOCUMENT).
      // r4-api-workspace-isolation: only same-workspace endpoints receive events.
      const rows = await db
        .select()
        .from(webhook_endpoints)
        .where(and(eq(webhook_endpoints.active, true), eq(webhook_endpoints.workspace_id, workspaceId)))
        .orderBy(asc(webhook_endpoints.id));
      return rows.map(mapToInternal);
    },

    async update(workspaceId, id, input: UpdateWebhookEndpointInput) {
      const patch: Record<string, unknown> = { updated_at: new Date() };
      if (input.name !== undefined) patch['name'] = input.name;
      if (input.url !== undefined) patch['url'] = input.url;
      if (input.collection_pattern !== undefined)
        patch['collection_pattern'] = input.collection_pattern;
      if (input.active !== undefined) patch['active'] = input.active;

      const [row] = await db
        .update(webhook_endpoints)
        .set(patch)
        .where(and(eq(webhook_endpoints.id, id), eq(webhook_endpoints.workspace_id, workspaceId)))
        .returning();
      return row === undefined ? null : mapToPublic(row);
    },

    async delete(workspaceId, id) {
      // FK ON DELETE CASCADE in schema R0.2 — deliveries auto-removed.
      const deleted = await db
        .delete(webhook_endpoints)
        .where(and(eq(webhook_endpoints.id, id), eq(webhook_endpoints.workspace_id, workspaceId)))
        .returning({ id: webhook_endpoints.id });
      return deleted.length > 0;
    },

    async recordDelivery(input: RecordDeliveryInput): Promise<{ id: string }> {
      const id = `${DELIVERY_ID_PREFIX}${createId()}`;
      await db.insert(webhook_deliveries).values({
        id,
        endpoint_id: input.endpoint_id,
        event_type: input.event_type,
        payload: input.payload,
      });
      return { id };
    },

    async listDeliveries(workspaceId, opts): Promise<PaginatedList<WebhookDeliveryRecord>> {
      const limit = opts?.limit ?? DEFAULT_PAGE_LIMIT;
      const cursor = opts?.cursor ?? null;
      // r4-api-workspace-isolation: scope deliveries to endpoints owned by the
      // caller's workspace via inner join on the parent endpoint.
      const conditions = [
        eq(webhook_endpoints.workspace_id, workspaceId),
        opts?.endpoint_id !== undefined ? eq(webhook_deliveries.endpoint_id, opts.endpoint_id) : undefined,
        cursor !== null ? gt(webhook_deliveries.id, cursor) : undefined,
      ].filter((c): c is NonNullable<typeof c> => c !== undefined);
      const where = conditions.length === 1 ? conditions[0] : and(...conditions);
      const rows = (
        await db
          .select()
          .from(webhook_deliveries)
          .innerJoin(webhook_endpoints, eq(webhook_deliveries.endpoint_id, webhook_endpoints.id))
          .where(where)
          .orderBy(asc(webhook_deliveries.id))
          .limit(limit)
      ).map((r) => r.webhook_deliveries);
      const items = rows.map(mapDeliveryRow);
      const next_cursor =
        items.length === limit ? (items[items.length - 1]?.id ?? null) : null;
      return { items, next_cursor };
    },

    async markDelivered(deliveryId: string, at: Date): Promise<boolean> {
      // Increment attempt_count + set delivered_at. Drizzle's `sql` helper
      // would be ideal but a two-stage SELECT+UPDATE in a tx is simpler and
      // race-safe (worker is single-attempt-per-job; pg-boss prevents
      // concurrent re-processing via SELECT FOR UPDATE on the job row).
      return db.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(webhook_deliveries)
          .where(eq(webhook_deliveries.id, deliveryId))
          .limit(1);
        if (existing[0] === undefined) return false;
        const result = await tx
          .update(webhook_deliveries)
          .set({
            delivered_at: at,
            attempt_count: existing[0].attempt_count + 1,
          })
          .where(eq(webhook_deliveries.id, deliveryId))
          .returning({ id: webhook_deliveries.id });
        return result.length > 0;
      });
    },

    async markFailed(deliveryId: string, input: MarkFailedInput): Promise<boolean> {
      const result = await db
        .update(webhook_deliveries)
        .set({
          failed_at: input.at,
          attempt_count: input.attempt_count,
          next_retry_at: input.next_retry_at ?? null,
        })
        .where(eq(webhook_deliveries.id, deliveryId))
        .returning({ id: webhook_deliveries.id });
      return result.length > 0;
    },

    async claimOrphanedDeliveries(args: { limit: number; olderThan: Date }) {
      // r6-api-webhook-outbox (ADR D3): claim orphaned deliveries — no terminal
      // state, never enqueued, older than the threshold (the original send
      // never landed). FOR UPDATE SKIP LOCKED lets concurrent reconcilers claim
      // disjoint batches without blocking. Idempotency of the actual re-enqueue
      // is guaranteed by pg-boss singletonKey=delivery_id (ADR D2), so the claim
      // does not stamp inside the lock — the reconciler stamps after a
      // successful send (a send failure leaves the row claimable next tick).
      return db.transaction(async (tx) => {
        const rows = await tx
          .select({
            id: webhook_deliveries.id,
            endpoint_id: webhook_deliveries.endpoint_id,
            payload: webhook_deliveries.payload,
          })
          .from(webhook_deliveries)
          .where(
            and(
              isNull(webhook_deliveries.delivered_at),
              isNull(webhook_deliveries.failed_at),
              isNull(webhook_deliveries.enqueued_at),
              lt(webhook_deliveries.created_at, args.olderThan),
            ),
          )
          .orderBy(asc(webhook_deliveries.created_at))
          .limit(args.limit)
          .for('update', { skipLocked: true });
        return rows.map((r) => ({
          id: r.id,
          endpoint_id: r.endpoint_id,
          payload: r.payload as Record<string, unknown>,
        }));
      });
    },

    async stampEnqueued(deliveryId: string, at: Date): Promise<void> {
      await db
        .update(webhook_deliveries)
        .set({ enqueued_at: at })
        .where(eq(webhook_deliveries.id, deliveryId));
    },
  };
}
