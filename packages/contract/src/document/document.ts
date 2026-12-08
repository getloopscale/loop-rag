import { z } from 'zod';

import { IdSchema } from '../_shared/id.js';
import { MetadataRecordSchema } from '../_shared/metadata-value.js';

import { DocumentStatusSchema } from './document-status.js';

export const DocumentIdSchema = IdSchema('doc');

/**
 * D11 discriminated union — source_type ⇄ source_uri invariant.
 */
export const DocumentSourceSchema = z.discriminatedUnion('source_type', [
  z.object({ source_type: z.literal('raw'), source_uri: z.null() }),
  z.object({ source_type: z.literal('url'), source_uri: z.string().url() }),
  z.object({ source_type: z.literal('upload'), source_uri: z.string().nullable() }),
  z.object({ source_type: z.literal('wiki'), source_uri: z.null() }),
]);
export type DocumentSource = z.infer<typeof DocumentSourceSchema>;

/**
 * Public Document entity. Internal fields (current_step) sit in an optional
 * `internal` envelope per ADR D5.
 */
export const DocumentSchema = z
  .object({
    id: DocumentIdSchema,
    collection: z.string().min(1),
    status: DocumentStatusSchema,
    name: z.string().min(1),
    external_id: z.string().nullable().optional(),
    /** M11 ingest-robustness (ADR D1): monotonic revision counter, 1 on create. */
    version: z.number().int().min(1).default(1),
    size_bytes: z.number().int().min(0).nullable().optional(),
    page_count: z.number().nullable().optional(),
    chunk_count: z.number().int().min(0).nullable().optional(),
    metadata: MetadataRecordSchema.default({}),
    errors: z.array(z.string()).default([]),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
    internal: z.object({ current_step: z.string().optional() }).optional(),
  })
  .and(DocumentSourceSchema);
export type Document = z.infer<typeof DocumentSchema>;
