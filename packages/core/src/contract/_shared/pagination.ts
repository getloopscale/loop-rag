import { z } from 'zod';

/**
 * Opaque cursor for list-endpoint pagination (D8 — verbatim from the reference).
 * Cap at 2048 chars to defend against pathological payloads.
 */
export const CursorSchema = z.string().min(1).max(2048);
export type Cursor = z.infer<typeof CursorSchema>;

export const PaginationMetaSchema = z.object({
  next_cursor: z.union([CursorSchema, z.null()]),
  has_more: z.boolean(),
});
export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

/**
 * Wrap any item schema as a paginated response: { items, pagination }.
 */
export function paginated<T extends z.ZodTypeAny>(
  item: T,
): z.ZodObject<{ items: z.ZodArray<T>; pagination: typeof PaginationMetaSchema }> {
  return z.object({
    items: z.array(item),
    pagination: PaginationMetaSchema,
  });
}

/**
 * List-request query params common across modules.
 */
export const ListParamsSchema = z.object({
  cursor: CursorSchema.optional(),
  limit: z.number().int().min(1).max(100).default(25),
});
export type ListParams = z.infer<typeof ListParamsSchema>;
