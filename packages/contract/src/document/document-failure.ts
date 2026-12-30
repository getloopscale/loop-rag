import { z } from 'zod';

/** Why a document failed. The message is written by the server and never has text of a provider. */
export const DocumentFailureSchema = z.object({
  code: z.enum(['no_text', 'unreadable', 'embedding_failed', 'temporarily_unavailable', 'worker_stopped', 'internal_error']),
  message: z.string(),
});
export type DocumentFailure = z.infer<typeof DocumentFailureSchema>;
