import { z } from 'zod';

import { IdSchema } from '../_shared/id.js';

import { ElementLocationSchema } from './location.js';

export const ElementIdSchema = IdSchema('elt');

/**
 * Sub-shapes for parsing elements (RAG vendor ApiElement oneOf, subset for MVP).
 */
const baseElement = {
  id: ElementIdSchema,
  document_id: z.string(),
  index: z.number().int().min(0),
  location: ElementLocationSchema,
  created_at: z.string().datetime(),
};

export const TextElementSchema = z.object({ ...baseElement, kind: z.literal('text'), text: z.string() });
export const TitleElementSchema = z.object({ ...baseElement, kind: z.literal('title'), text: z.string(), level: z.number().int().min(1).max(6) });
export const TableElementSchema = z.object({
  ...baseElement,
  kind: z.literal('table'),
  rows: z.array(z.array(z.string())),
  has_header: z.boolean().default(false),
});
export const FigureElementSchema = z.object({ ...baseElement, kind: z.literal('figure'), caption: z.string().nullable() });
export const CodeElementSchema = z.object({ ...baseElement, kind: z.literal('code'), text: z.string(), language: z.string().nullable() });
export const CaptionElementSchema = z.object({ ...baseElement, kind: z.literal('caption'), text: z.string() });

export const ElementSchema = z.discriminatedUnion('kind', [
  TextElementSchema,
  TitleElementSchema,
  TableElementSchema,
  FigureElementSchema,
  CodeElementSchema,
  CaptionElementSchema,
]);
export type Element = z.infer<typeof ElementSchema>;
