import { z } from 'zod';

/**
 * Supported webhook event types. `reserved` is a forward-compatible literal
 * for future events; consumers MUST tolerate it with opaque `data: unknown`.
 */
export const EventTypeSchema = z.enum([
  'document.created',
  'document.status_changed',
  // M11 ingest-robustness (ADR D3): granular lifecycle events. `<resource>.<past-tense>`
  // naming (stripe/inngest convention). Added alongside — NOT replacing —
  // `document.status_changed`, which is retained for backward compatibility.
  'document.ready',
  'document.failed',
  'document.version_created',
  'document.deleted',
  'collection.created',
  'collection.updated',
  'collection.deleted',
  'collection.limit_exceeded',
  'reserved',
]);
export type EventType = z.infer<typeof EventTypeSchema>;
