import { z } from 'zod';

import { MetadataRecordSchema } from '../_shared/metadata-value.js';

import { ModeSchema } from './mode.js';

const baseShared = z.object({
  name: z.string().min(1).max(512).optional(),
  external_id: z.string().min(1).max(512).nullable().optional(),
  // #96: the server reads `collection_id` from the create body (documents.ts) — the field
  // was named `collection` here, so SDK/MCP callers 422'd. Aligned to `collection_id`.
  collection_id: z.string().min(1).optional(),
  metadata: MetadataRecordSchema.default({}),
  mode: ModeSchema.optional(),
});

/** POST /documents/raw — text content body */
export const CreateDocumentRawParamsSchema = baseShared.extend({
  content: z.string().min(1),
});
export type CreateDocumentRawParams = z.infer<typeof CreateDocumentRawParamsSchema>;

/** POST /documents/url — fetch from URL */
export const CreateDocumentFromUrlParamsSchema = baseShared.extend({
  url: z.string().url(),
});
export type CreateDocumentFromUrlParams = z.infer<typeof CreateDocumentFromUrlParamsSchema>;

/** PUT /documents/{id}/raw */
export const UpdateDocumentRawParamsSchema = z.object({
  content: z.string().min(1),
  metadata: MetadataRecordSchema.optional(),
  mode: ModeSchema.optional(),
});
export type UpdateDocumentRawParams = z.infer<typeof UpdateDocumentRawParamsSchema>;

/** PUT /documents/{id}/url */
export const UpdateDocumentFromUrlParamsSchema = z.object({
  url: z.string().url(),
  metadata: MetadataRecordSchema.optional(),
  mode: ModeSchema.optional(),
});
export type UpdateDocumentFromUrlParams = z.infer<typeof UpdateDocumentFromUrlParamsSchema>;

/** PATCH /documents/{id}/metadata — partial metadata update */
export const PatchDocumentMetadataParamsSchema = z.object({
  name: z.string().min(1).max(512).optional(),
  metadata: MetadataRecordSchema.optional(),
  /** The person who answers for the document. Null leaves it without one. */
  owner_id: z.string().min(1).max(256).nullable().optional(),
});
export type PatchDocumentMetadataParams = z.infer<typeof PatchDocumentMetadataParamsSchema>;
