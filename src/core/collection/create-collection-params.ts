import { z } from 'zod';

import { CollectionLimitsSchema, CollectionNameSchema } from './collection.js';

/**
 * Request body for POST /collections (was POST /partitions in RAG vendor).
 */
export const CreateCollectionParamsSchema = z
  .object({
    name: CollectionNameSchema,
    description: z.string().max(2048).nullable().optional(),
    context_aware: z.boolean().default(false),
    metadata_schema: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .merge(CollectionLimitsSchema);
export type CreateCollectionParams = z.infer<typeof CreateCollectionParamsSchema>;

/**
 * Request body for PATCH /collections/{id}.
 */
export const UpdateCollectionParamsSchema = z
  .object({
    description: z.string().max(2048).nullable().optional(),
    context_aware: z.boolean().optional(),
    metadata_schema: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict();
export type UpdateCollectionParams = z.infer<typeof UpdateCollectionParamsSchema>;

/**
 * Request body for PUT /collections/{id}/limits.
 */
export const SetCollectionLimitsParamsSchema = CollectionLimitsSchema;
export type SetCollectionLimitsParams = z.infer<typeof SetCollectionLimitsParamsSchema>;
