import { z } from 'zod';

/** Another document with the same text and the same passage (#546). */
export const SamePassageSchema = z.object({
  document_id: z.string(),
  name: z.string(),
  /** The address at the source, when a connector brought the document. */
  source_url: z.string().optional(),
});
export type SamePassage = z.infer<typeof SamePassageSchema>;
