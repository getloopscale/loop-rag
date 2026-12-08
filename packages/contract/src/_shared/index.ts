/**
 * Default embedding dimensionality — matches R0.2 schema `vector(1536)` and
 * OpenAI text-embedding-3-small default output width.
 */
export const DEFAULT_EMBEDDING_DIM = 1536;

export { ApiErrorSchema, type ApiError } from './error.js';
export { IdSchema, makeId, PrefixError } from './id.js';
export {
  MetadataRecordSchema,
  MetadataValueSchema,
  RESERVED_METADATA_KEYS,
  type MetadataRecord,
  type MetadataValue,
} from './metadata-value.js';
export {
  CursorSchema,
  ListParamsSchema,
  PaginationMetaSchema,
  paginated,
  type Cursor,
  type ListParams,
  type PaginationMeta,
} from './pagination.js';
