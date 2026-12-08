import { z } from 'zod';

/** Connection lifecycle status (mirrors the server `ConnectionStatus`). */
export const ConnectionStatusSchema = z.enum(['active', 'syncing', 'error', 'revoked', 'expired']);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

/**
 * Wire shape of a connector connection as returned by the API. It NEVER carries the
 * encrypted credential columns (the server `presentConnection` strips them — Rule 8).
 */
export const ConnectionSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  collection_id: z.string(),
  provider_id: z.string(),
  status: ConnectionStatusSchema,
  cursor: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Connection = z.infer<typeof ConnectionSchema>;
