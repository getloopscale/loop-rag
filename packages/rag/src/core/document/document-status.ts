import { z } from 'zod';

/**
 * Public document status — 4-state per ADR D5.
 * Internal pipeline steps (partitioning/refined/chunked/indexed/...) are
 * kept in an optional `internal` envelope, NOT part of the public contract.
 */
export const DocumentStatusSchema = z.enum(['pending', 'processing', 'ready', 'failed']);
export type DocumentStatus = z.infer<typeof DocumentStatusSchema>;
