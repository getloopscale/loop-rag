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
  secret: z.string().nullable(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type WebhookEndpoint = z.infer<typeof WebhookEndpointSchema>;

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
