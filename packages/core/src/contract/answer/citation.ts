import { z } from 'zod';

export const CitationSchema = z.object({
  document_id: z.string(),
  chunk_id: z.string(),
  source: z.string().optional(),
  page: z.number().int().min(1).optional(),
  span: z
    .object({
      start: z.number().int().min(0),
      end: z.number().int().min(0),
    })
    .optional(),
});
export type Citation = z.infer<typeof CitationSchema>;
