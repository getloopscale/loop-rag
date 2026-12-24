import { z } from 'zod';

import { CollectionLimitsSchema, CollectionNameSchema } from './collection.js';

const DescriptionSchema = z.string().max(2048).nullable().optional();
const MetadataSchema = z.record(z.string(), z.unknown()).optional();

/** Request body for POST /collections. The server refuses any other field. */
export const CreateCollectionParamsSchema = z
  .object({ name: CollectionNameSchema, description: DescriptionSchema, metadata: MetadataSchema })
  .strict();
export type CreateCollectionParams = z.infer<typeof CreateCollectionParamsSchema>;

/** Request body for PATCH /collections/{id}. The server refuses any other field. */
export const UpdateCollectionParamsSchema = z
  .object({ name: CollectionNameSchema.nullable().optional(), description: DescriptionSchema, metadata: MetadataSchema })
  .strict();
export type UpdateCollectionParams = z.infer<typeof UpdateCollectionParamsSchema>;

/**
 * Request body for PUT /collections/{id}/limits.
 */
export const SetCollectionLimitsParamsSchema = CollectionLimitsSchema;
export type SetCollectionLimitsParams = z.infer<typeof SetCollectionLimitsParamsSchema>;
