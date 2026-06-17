/**
 * R4.1.6 T2.1 — WebhookEndpointsRepository interface + in-memory impl.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1
 *
 * Mirror of CollectionsRepository (rc.10) for endpoint CRUD + delivery audit.
 * The in-memory variant lets contract tests exercise handlers without
 * dragging a real Pool; the Postgres sibling lands in T2.2.
 *
 * Per ADR D1: the `secret` is generated server-side at create time + returned
 * ONCE in the response; subsequent reads MUST NOT expose it. Internal
 * methods (`listActive`, `getInternalById`) DO expose the secret because
 * the delivery worker (T3.1) needs it for signing.
 */
import { randomBytes } from 'node:crypto';

import { createId } from '@paralleldrive/cuid2';

const ID_PREFIX = 'wh_';
const DELIVERY_ID_PREFIX = 'whd_';

/** Public-shape endpoint — secret is ALWAYS null when read via this view. */
export interface WebhookEndpointPublic {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly collection_pattern: string | null;
  readonly active: boolean;
  readonly secret: null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Internal-shape endpoint — INCLUDES secret for delivery worker signing. */
export interface WebhookEndpointInternal {
  readonly id: string;
  /** r4-api-workspace-isolation — owning workspace (tenant boundary). */
  readonly workspace_id: string;
  readonly name: string;
  readonly url: string;
  readonly collection_pattern: string | null;
  readonly active: boolean;
  readonly secret: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Response of `create` — secret returned ONCE here, never again. */
export interface CreateWebhookEndpointResult {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly collection_pattern: string | null;
  readonly active: boolean;
  readonly secret: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateWebhookEndpointInput {
  readonly name: string;
  readonly url: string;
  readonly collection_pattern?: string | null | undefined;
  readonly active?: boolean | undefined;
}

export interface UpdateWebhookEndpointInput {
  readonly name?: string | undefined;
  readonly url?: string | undefined;
  readonly collection_pattern?: string | null | undefined;
  readonly active?: boolean | undefined;
}

export interface ListOptions {
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface PaginatedList<T> {
  readonly items: readonly T[];
  readonly next_cursor: string | null;
}

export interface WebhookDeliveryRecord {
  readonly id: string;
  readonly endpoint_id: string;
  readonly event_type: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly attempt_count: number;
  readonly delivered_at: string | null;
  readonly failed_at: string | null;
  readonly next_retry_at: string | null;
  readonly created_at: string;
}

export interface RecordDeliveryInput {
  readonly endpoint_id: string;
  readonly event_type: string;
  readonly payload: Record<string, unknown>;
}

export interface MarkFailedInput {
  readonly at: Date;
  readonly attempt_count: number;
  readonly next_retry_at?: Date | null;
}

export interface ListActiveFilter {
  readonly collection?: string;
}

/**
 * r4-api-workspace-isolation — HTTP-addressable methods take `workspaceId`
 * first (mandatory); cross-workspace access resolves null/false/empty → 404.
 * `listActive` is workspace-scoped so a collection event in workspace A never
 * delivers to workspace B's endpoints. The worker-internal delivery methods
 * (getInternalById/recordDelivery/markDelivered/markFailed) act on delivery
 * rows reached only through the workspace-scoped listActive path and stay
 * unscoped by design.
 */
export interface WebhookEndpointsRepository {
  create(workspaceId: string, input: CreateWebhookEndpointInput): Promise<CreateWebhookEndpointResult>;
  getById(workspaceId: string, id: string): Promise<WebhookEndpointPublic | null>;
  getInternalById(id: string): Promise<WebhookEndpointInternal | null>;
  list(workspaceId: string, opts?: ListOptions): Promise<PaginatedList<WebhookEndpointPublic>>;
  listActive(workspaceId: string, filter?: ListActiveFilter): Promise<readonly WebhookEndpointInternal[]>;
  update(workspaceId: string, id: string, input: UpdateWebhookEndpointInput): Promise<WebhookEndpointPublic | null>;
  delete(workspaceId: string, id: string): Promise<boolean>;
  recordDelivery(input: RecordDeliveryInput): Promise<{ id: string }>;
  listDeliveries(
    workspaceId: string,
    opts?: ListOptions & { endpoint_id?: string },
  ): Promise<PaginatedList<WebhookDeliveryRecord>>;
  markDelivered(deliveryId: string, at: Date): Promise<boolean>;
  markFailed(deliveryId: string, input: MarkFailedInput): Promise<boolean>;
}

function generateSecret(): string {
  return randomBytes(24).toString('base64url');
}

function redact(internal: WebhookEndpointInternal): WebhookEndpointPublic {
  return {
    id: internal.id,
    name: internal.name,
    url: internal.url,
    collection_pattern: internal.collection_pattern,
    active: internal.active,
    secret: null,
    created_at: internal.created_at,
    updated_at: internal.updated_at,
  };
}

function paginate<T extends { id: string }>(
  all: readonly T[],
  opts: ListOptions | undefined,
): PaginatedList<T> {
  const limit = opts?.limit ?? 50;
  const cursor = opts?.cursor ?? null;
  const sorted = [...all].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const startIdx = cursor === null ? 0 : sorted.findIndex((x) => x.id > cursor);
  if (startIdx < 0) return { items: [], next_cursor: null };
  const page = sorted.slice(startIdx, startIdx + limit);
  const next_cursor = page.length === limit ? (page[page.length - 1]?.id ?? null) : null;
  return { items: page, next_cursor };
}

export function createInMemoryWebhookEndpointsRepository(): WebhookEndpointsRepository {
  const endpoints = new Map<string, WebhookEndpointInternal>();
  const deliveries = new Map<string, WebhookDeliveryRecord>();

  /** Return the endpoint only when it belongs to the caller's workspace. */
  const owned = (workspaceId: string, id: string): WebhookEndpointInternal | undefined => {
    const e = endpoints.get(id);
    return e !== undefined && e.workspace_id === workspaceId ? e : undefined;
  };

  return {
    create(workspaceId, input) {
      const now = new Date().toISOString();
      const internal: WebhookEndpointInternal = {
        id: `${ID_PREFIX}${createId()}`,
        workspace_id: workspaceId,
        name: input.name,
        url: input.url,
        collection_pattern: input.collection_pattern ?? null,
        active: input.active ?? true,
        secret: generateSecret(),
        created_at: now,
        updated_at: now,
      };
      endpoints.set(internal.id, internal);
      return Promise.resolve({ ...internal });
    },
    getById(workspaceId, id) {
      const internal = owned(workspaceId, id);
      return Promise.resolve(internal ? redact(internal) : null);
    },
    getInternalById(id) {
      return Promise.resolve(endpoints.get(id) ?? null);
    },
    list(workspaceId, opts) {
      const all = Array.from(endpoints.values())
        .filter((e) => e.workspace_id === workspaceId)
        .map(redact);
      return Promise.resolve(paginate(all, opts));
    },
    listActive(workspaceId, filter) {
      const result = Array.from(endpoints.values()).filter(
        (e) => e.active && e.workspace_id === workspaceId,
      );
      if (filter?.collection !== undefined) {
        // v1: collection_pattern persisted but NOT consulted for filtering
        // (Unresolved Question Q1 / EC-13 DOCUMENT — emission goes to ALL
        // active endpoints IN THE WORKSPACE). Filter applies post-v1.
      }
      return Promise.resolve(result);
    },
    update(workspaceId, id, input) {
      const existing = owned(workspaceId, id);
      if (existing === undefined) return Promise.resolve(null);
      const updated: WebhookEndpointInternal = {
        ...existing,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.url !== undefined ? { url: input.url } : {}),
        ...(input.collection_pattern !== undefined
          ? { collection_pattern: input.collection_pattern }
          : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        updated_at: new Date().toISOString(),
      };
      endpoints.set(id, updated);
      return Promise.resolve(redact(updated));
    },
    delete(workspaceId, id) {
      if (owned(workspaceId, id) === undefined) return Promise.resolve(false);
      const existed = endpoints.delete(id);
      if (existed) {
        // FK ON DELETE CASCADE in schema — mirror it in-memory.
        for (const [deliveryId, delivery] of deliveries) {
          if (delivery.endpoint_id === id) deliveries.delete(deliveryId);
        }
      }
      return Promise.resolve(existed);
    },
    recordDelivery(input) {
      const id = `${DELIVERY_ID_PREFIX}${createId()}`;
      const record: WebhookDeliveryRecord = {
        id,
        endpoint_id: input.endpoint_id,
        event_type: input.event_type,
        payload: input.payload,
        attempt_count: 0,
        delivered_at: null,
        failed_at: null,
        next_retry_at: null,
        created_at: new Date().toISOString(),
      };
      deliveries.set(id, record);
      return Promise.resolve({ id });
    },
    listDeliveries(workspaceId, opts) {
      // Scope to deliveries whose parent endpoint is in the caller's workspace.
      let all = Array.from(deliveries.values()).filter((d) => {
        const ep = endpoints.get(d.endpoint_id);
        return ep !== undefined && ep.workspace_id === workspaceId;
      });
      if (opts?.endpoint_id !== undefined) {
        all = all.filter((d) => d.endpoint_id === opts.endpoint_id);
      }
      return Promise.resolve(paginate(all, opts));
    },
    markDelivered(deliveryId, at) {
      const existing = deliveries.get(deliveryId);
      if (existing === undefined) return Promise.resolve(false);
      deliveries.set(deliveryId, {
        ...existing,
        delivered_at: at.toISOString(),
        attempt_count: existing.attempt_count + 1,
      });
      return Promise.resolve(true);
    },
    markFailed(deliveryId, input) {
      const existing = deliveries.get(deliveryId);
      if (existing === undefined) return Promise.resolve(false);
      deliveries.set(deliveryId, {
        ...existing,
        failed_at: input.at.toISOString(),
        attempt_count: input.attempt_count,
        next_retry_at: input.next_retry_at?.toISOString() ?? null,
      });
      return Promise.resolve(true);
    },
  };
}
