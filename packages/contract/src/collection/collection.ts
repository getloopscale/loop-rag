import { z } from 'zod';

import { IdSchema } from '../_shared/id.js';

/**
 * Collection (ex-partition per ADR D3). Multi-tenant primitive.
 * Name: lowercase alphanumeric + _ + -, max 64 chars, no leading/trailing dash (EC-16).
 */
export const COLLECTION_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,62}[a-z0-9]$|^[a-z0-9]$/;

export const CollectionNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(COLLECTION_NAME_REGEX, {
    message: 'collection name must be lowercase alphanumeric + _ + -; no leading/trailing dash',
  });

export const CollectionIdSchema = IdSchema('col');

export const CollectionLimitsSchema = z.object({
  pages_hosted_limit_monthly: z.number().int().min(1).nullable().optional(),
  pages_processed_limit_monthly: z.number().int().min(1).nullable().optional(),
  pages_hosted_limit_max: z.number().int().min(1).nullable().optional(),
  pages_processed_limit_max: z.number().int().min(1).nullable().optional(),
});
export type CollectionLimits = z.infer<typeof CollectionLimitsSchema>;

/** A collection as every endpoint returns it. The server may add fields. */
export const CollectionSchema = z.object({
  id: CollectionIdSchema,
  workspace_id: z.string(),
  /** Null when it was created without one. */
  name: z.string().nullable(),
  description: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.string().datetime(),
});
export type Collection = z.infer<typeof CollectionSchema>;
