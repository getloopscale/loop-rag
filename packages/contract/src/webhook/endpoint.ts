import { z } from 'zod';

import { IdSchema } from '../_shared/id.js';

export const WebhookEndpointIdSchema = IdSchema('wh');

/**
 * Webhook URL: max 2083 chars; must be http(s) (EC-20).
 */
export const WebhookUrlSchema = z
  .string()
  .url()
  .max(2083)
  .refine((u) => /^https?:\/\//.test(u), { message: 'webhook URL must use http or https' });

export const WebhookEndpointSchema = z.object({
  id: WebhookEndpointIdSchema,
  name: z.string().min(1).max(255),
  url: WebhookUrlSchema,
  collection_pattern: z.string().nullable(),
  active: z.boolean(),
  // The signing secret is returned ONCE in the create (201) response; every
  // read view (GET/list/PATCH) redacts it to null — see WebhookEndpointReadSchema.
  secret: z.string().nullable(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type WebhookEndpoint = z.infer<typeof WebhookEndpointSchema>;

/**
 * Read view of an endpoint (GET / list / PATCH responses): identical to the
 * create response EXCEPT the `secret` is ALWAYS null (it is never retrievable
 * after creation). Derived from `WebhookEndpointSchema` so the contract stays
 * DRY — the shape cannot drift from the create schema.
 */
export const WebhookEndpointReadSchema = WebhookEndpointSchema.extend({
  secret: z.null(),
});
export type WebhookEndpointRead = z.infer<typeof WebhookEndpointReadSchema>;

export const CreateWebhookEndpointParamsSchema = z
  .object({
    name: z.string().min(1).max(255),
    url: WebhookUrlSchema,
    collection_pattern: z.string().nullable().optional(),
    active: z.boolean().default(true),
  })
  .strict();
export type CreateWebhookEndpointParams = z.infer<typeof CreateWebhookEndpointParamsSchema>;

export const UpdateWebhookEndpointParamsSchema = z
  .object({
    name: z.string().min(1).max(255).optional(),
    url: WebhookUrlSchema.optional(),
    collection_pattern: z.string().nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();
export type UpdateWebhookEndpointParams = z.infer<typeof UpdateWebhookEndpointParamsSchema>;
