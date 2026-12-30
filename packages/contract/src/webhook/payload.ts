import { z } from 'zod';

import { DocumentFailureSchema } from '../document/document-failure.js';
import { DocumentStatusSchema } from '../document/document-status.js';

/**
 * D12: every payload sub-schema uses .strict() to prevent `current_step`
 * (or any future internal field) from leaking via naive { data: documentRow }.
 */
const DocumentCreatedDataSchema = z
  .object({
    document_id: z.string(),
    collection: z.string(),
    occurred_at: z.string().datetime(),
  })
  .strict();

const DocumentStatusChangedDataSchema = z
  .object({
    document_id: z.string(),
    collection: z.string(),
    old_status: DocumentStatusSchema,
    new_status: DocumentStatusSchema,
    occurred_at: z.string().datetime(),
  })
  .strict();

const DocumentDeletedDataSchema = z
  .object({
    document_id: z.string(),
    collection: z.string(),
    occurred_at: z.string().datetime(),
  })
  .strict();

/**
 * M11 ingest-robustness (ADR D3): granular lifecycle payloads.
 * `document.ready` / `document.failed` mirror the created/deleted shape;
 * `document.version_created` additionally carries the new `version` counter so
 * a subscriber knows which revision was created without a follow-up GET.
 */
const DocumentLifecycleDataSchema = z
  .object({
    document_id: z.string(),
    collection: z.string(),
    occurred_at: z.string().datetime(),
  })
  .strict();

/** `failure` is absent for a document that failed before the server kept the reason. */
const DocumentFailedDataSchema = DocumentLifecycleDataSchema.extend({ failure: DocumentFailureSchema.optional() }).strict();

const DocumentVersionCreatedDataSchema = z
  .object({
    document_id: z.string(),
    collection: z.string(),
    version: z.number().int().min(1),
    occurred_at: z.string().datetime(),
  })
  .strict();

const CollectionEventDataSchema = z
  .object({
    collection: z.string(),
    occurred_at: z.string().datetime(),
  })
  .strict();

const CollectionLimitExceededDataSchema = z
  .object({
    collection: z.string(),
    limit: z.enum(['pages_hosted', 'pages_processed']),
    limit_value: z.number().int().min(1),
    current_value: z.number().int().min(0),
    occurred_at: z.string().datetime(),
  })
  .strict();

/**
 * Discriminated union. `reserved` admits opaque data for forward compat (EC-21).
 */
export const WebhookPayloadSchema = z.discriminatedUnion('event_type', [
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('document.created'),
      data: DocumentCreatedDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('document.status_changed'),
      data: DocumentStatusChangedDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('document.ready'),
      data: DocumentLifecycleDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('document.failed'),
      data: DocumentFailedDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('document.version_created'),
      data: DocumentVersionCreatedDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('document.deleted'),
      data: DocumentDeletedDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('collection.created'),
      data: CollectionEventDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('collection.updated'),
      data: CollectionEventDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('collection.deleted'),
      data: CollectionEventDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('collection.limit_exceeded'),
      data: CollectionLimitExceededDataSchema,
    })
    .strict(),
  z
    .object({
      event_id: z.string(),
      event_type: z.literal('reserved'),
      data: z.unknown(),
    })
    .strict(),
]);
export type WebhookPayload = z.infer<typeof WebhookPayloadSchema>;
