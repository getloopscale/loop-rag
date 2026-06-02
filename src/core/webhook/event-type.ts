import { z } from 'zod';

/**
 * Supported webhook event types. `reserved` is a forward-compatible literal
 * for future events; consumers MUST tolerate it with opaque `data: unknown`.
 */
export const EventTypeSchema = z.enum([
  'document.created',
  'document.status_changed',
  'document.deleted',
  'collection.created',
  'collection.updated',
  'collection.deleted',
  'collection.limit_exceeded',
  'reserved',
]);
export type EventType = z.infer<typeof EventTypeSchema>;
