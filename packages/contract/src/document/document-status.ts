import { z } from 'zod';

/**
 * Public document status — 5-state per R4.1.3 ADR D6 (EC-3 absorbed).
 * R4.1.3 fix F-arch-6: `deleting` added as the explicit cancel-in-flight
 * coordination state used by the api worker (T2.4 ingest-state-machine).
 * Internal pipeline steps (partitioning/refined/chunked/indexed/...) are
 * kept in an optional `internal` envelope, NOT part of the public contract.
 */
export const DocumentStatusSchema = z.enum(['pending', 'processing', 'ready', 'failed', 'deleting']);
export type DocumentStatus = z.infer<typeof DocumentStatusSchema>;
