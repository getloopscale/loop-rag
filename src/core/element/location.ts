import { z } from 'zod';

export const BoundingBoxLocationSchema = z.object({
  kind: z.literal('bbox'),
  page: z.number().int().min(1),
  x0: z.number(),
  y0: z.number(),
  x1: z.number(),
  y1: z.number(),
});
export type BoundingBoxLocation = z.infer<typeof BoundingBoxLocationSchema>;

const RawCharacterIndexLocationSchema = z.object({
  kind: z.literal('char_index'),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
});

export const CharacterIndexLocationSchema = RawCharacterIndexLocationSchema.refine(
  (l) => l.end >= l.start,
  { message: 'end must be >= start' },
);
export type CharacterIndexLocation = z.infer<typeof CharacterIndexLocationSchema>;

/**
 * discriminatedUnion requires plain ZodObject members (no ZodEffects),
 * so the end->=start refinement is applied at the union level via superRefine.
 */
export const ElementLocationSchema = z
  .discriminatedUnion('kind', [BoundingBoxLocationSchema, RawCharacterIndexLocationSchema])
  .superRefine((val, ctx) => {
    if (val.kind === 'char_index' && val.end < val.start) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'end must be >= start' });
    }
  });
export type ElementLocation = z.infer<typeof ElementLocationSchema>;
