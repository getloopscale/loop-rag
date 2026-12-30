import { z } from 'zod';

import { IdSchema } from '../_shared/id.js';
import { MetadataRecordSchema } from '../_shared/metadata-value.js';

import { DocumentFailureSchema } from './document-failure.js';
import { DocumentStatusSchema } from './document-status.js';
import { DocumentVerificationSchema } from './document-verification.js';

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

/** A document as every endpoint returns it. The server may add fields. */
export const DocumentSchema = z
  .object({
    id: DocumentIdSchema,
    workspace_id: z.string(),
    collection_id: z.string().min(1),
    status: DocumentStatusSchema,
    name: z.string().min(1),
    sha256_hash: z.string(),
    idempotency_key: z.string().nullable(),
    external_id: z.string().nullable(),
    /** Starts at 1 and goes up each time the content is replaced. */
    version: z.number().int().min(1),
    metadata: MetadataRecordSchema,
    /** Why it failed. Null in any other status, and for one that failed before the reason was kept. */
    failure: DocumentFailureSchema.nullable().optional(),
    /** The person who answers for it, as the caller named them. */
    owner_id: z.string().nullable().optional(),
    /** Whether somebody said that the text is right, and until when. */
    verification: DocumentVerificationSchema.optional(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
  })
  .and(DocumentSourceSchema);
export type Document = z.infer<typeof DocumentSchema>;
