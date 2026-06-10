import { z } from 'zod';

/**
 * Metadata value primitive (verbatim from the reference, D4 cross-ref):
 * string | number | boolean | string[].
 * Null is explicitly rejected (EC-15).
 */
export const MetadataValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);

export type MetadataValue = z.infer<typeof MetadataValueSchema>;

/**
 * Document/chunk metadata. Reserved keys (mirroring upstream contract):
 *   document_id, document_type, document_source, document_name,
 *   document_uploaded_at, start_time, end_time, chunk_content_type.
 * Also rejects keys starting with '$' (EC-5 — filter operator collision).
 */
export const RESERVED_METADATA_KEYS: ReadonlySet<string> = new Set([
  'document_id',
  'document_type',
  'document_source',
  'document_name',
  'document_uploaded_at',
  'start_time',
  'end_time',
  'chunk_content_type',
]);

export const MetadataRecordSchema = z
  .record(z.string(), MetadataValueSchema)
  .refine(
    (rec) => Object.keys(rec).every((k) => !RESERVED_METADATA_KEYS.has(k)),
    { message: 'metadata uses a reserved key (document_id, document_type, etc.)' },
  )
  .refine(
    (rec) => Object.keys(rec).every((k) => !k.startsWith('$')),
    { message: 'metadata keys must not start with $ (reserved for filter operators)' },
  );

export type MetadataRecord = z.infer<typeof MetadataRecordSchema>;
