import { z } from 'zod';

import { SamePassageSchema } from '../chunk/same-passage.js';
import { VerificationStateSchema } from '../document/document-verification.js';

export const CitationSchema = z.object({
  document_id: z.string(),
  chunk_id: z.string(),
  source: z.string().optional(),
  /** Whether the document was verified when the answer was given. */
  verification: VerificationStateSchema.optional(),
  /** The passage, as the model read it. */
  quote: z.string().optional(),
  /** The other places of the text that the person can read, 100 at most. Absent when there is none. */
  also_in: z.array(SamePassageSchema).optional(),
  /** The version of the document that has the passage. Absent when that version is no longer stored. */
  version: z.number().int().min(1).optional(),
  /** The page of a PDF where the passage starts. */
  page: z.number().int().min(1).optional(),
  /** The page where it ends, when it is another one. */
  last_page: z.number().int().min(1).optional(),
  /** Where the passage is in the text of `version`, as offsets of a JavaScript string (UTF-16). */
  span: z
    .object({
      start: z.number().int().min(0),
      end: z.number().int().min(0),
    })
    .optional(),
});
export type Citation = z.infer<typeof CitationSchema>;
