import { z } from 'zod';

/** Connection lifecycle status (mirrors the server `ConnectionStatus`). */
export const ConnectionStatusSchema = z.enum(['active', 'syncing', 'error', 'revoked', 'expired']);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

/** Why a run stopped. The message is written by the server and never has text of the provider. */
export const ConnectionFailureSchema = z.object({
  code: z.enum(['access_refused', 'rate_limited', 'source_unavailable', 'internal_error']),
  message: z.string(),
});
export type ConnectionFailure = z.infer<typeof ConnectionFailureSchema>;

/** Why one item of the source is out of date or absent. */
export const ConnectionItemFailureSchema = z.object({
  /** Reading it from the source, or keeping it as a document. */
  step: z.enum(['read', 'save']),
  code: z.enum(['not_found', 'access_refused', 'unreadable', 'too_large', 'source_unavailable', 'internal_error']),
  message: z.string(),
});
export type ConnectionItemFailure = z.infer<typeof ConnectionItemFailureSchema>;

/** An item that the last runs could not bring. */
export const FailedConnectionItemSchema = z.object({
  external_id: z.string(),
  name: z.string(),
  failure: ConnectionItemFailureSchema,
});
export type FailedConnectionItem = z.infer<typeof FailedConnectionItemSchema>;

export const ReadableBySchema = z.enum(['workspace', 'source']);

/** Why a person does not find an item of a connection with `readable_by` = `source`. */
export const ReaderRefusalSchema = z.enum([
  'not_shared',
  /** The source does not tell who is in a group. */
  'shared_with_a_group',
  'sharing_not_shown',
  /** The source has not said for 23 hours who reads what. */
  'not_confirmed',
]);
export type ReaderRefusal = z.infer<typeof ReaderRefusalSchema>;

/** Who reads one item at the source. */
export const ConnectionItemReadersSchema = z.object({
  external_id: z.string(),
  name: z.string().nullable(),
  document_id: z.string(),
  /** `user:ana@example.com`, `domain:example.com` or `anyone`. */
  readers: z.array(z.string()),
  /** Why the list may miss somebody. Null when it is whole. */
  unknown: z.enum(['groups', 'not_shown']).nullable(),
  /** About the person of `email`, when the request has one. */
  can_read: z.boolean().optional(),
  refusal: ReaderRefusalSchema.nullable().optional(),
});
export type ConnectionItemReaders = z.infer<typeof ConnectionItemReadersSchema>;

/**
 * Wire shape of a connector connection as returned by the API. It NEVER carries the
 * encrypted credential columns (the server `presentConnection` strips them — Rule 8).
 */
export const ConnectionSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  collection_id: z.string(),
  provider_id: z.string(),
  /** Whether it can run. `active` does not say that its content is current: see `last_synced_at`. */
  status: ConnectionStatusSchema,
  cursor: z.string().nullable(),
  /** It runs by itself this often. */
  sync_interval_minutes: z.number().int().positive(),
  next_sync_at: z.string(),
  /** The end of the last run that went through everything, even if some items failed. */
  last_synced_at: z.string().nullable(),
  /** Why the last run stopped. Null when it ended. */
  failure: ConnectionFailureSchema.nullable(),
  /** The items of the source, and how many of them failed. */
  item_count: z.number().int().min(0),
  failed_item_count: z.number().int().min(0),
  /** Who finds what it brings: everybody in the workspace, or only who can read it at the source. */
  readable_by: ReadableBySchema,
  /** When the source last told who reads what. When it is 23 hours old, nobody finds what it brought. */
  readers_confirmed_at: z.string().nullable(),
  /** The items that may have readers whom the source did not tell. They do not find them. */
  unknown_reader_count: z.number().int().min(0),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Connection = z.infer<typeof ConnectionSchema>;
