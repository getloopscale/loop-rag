import { z } from 'zod';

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
