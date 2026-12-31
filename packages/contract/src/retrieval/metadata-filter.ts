import { z } from 'zod';

import { MetadataValueSchema } from '../_shared/metadata-value.js';

/**
 * MetadataFilter — Mongo-style (D4). EC-2: depth cap 8. EC-5: $-keys reserved.
 */
export const MAX_FILTER_DEPTH = 8;

const TOP_LEVEL_OPERATORS = new Set(['$and', '$or', '$not']);
// Value-position operators ($eq/$ne/$gt/$gte/$lt/$lte/$in/$nin) are
// enforced via ValueOperatorObjectSchema.strict() below.

/** A date (`2026-12-29`) or a moment with its time zone (`2026-12-29T14:00:00Z`). */
const DateValueSchema = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);

/** What `$gt`, `$gte`, `$lt` and `$lte` compare: numbers, or dates. */
const OrderedValueSchema = z.union([z.number(), DateValueSchema]);

/** Operator-keyed value object: `{$eq: ...}`, `{$in: [...]}`, etc. */
const ValueOperatorObjectSchema = z
  .object({
    $eq: MetadataValueSchema.optional(),
    $ne: MetadataValueSchema.optional(),
    $gt: OrderedValueSchema.optional(),
    $gte: OrderedValueSchema.optional(),
    $lt: OrderedValueSchema.optional(),
    $lte: OrderedValueSchema.optional(),
    $in: z.union([z.array(z.string()), z.array(z.number())]).optional(),
    $nin: z.union([z.array(z.string()), z.array(z.number())]).optional(),
    // M24 — jsonb array/key membership (e.g. okf_tags contains a tag).
    $contains: z.string().optional(),
  })
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'empty operator object' });

const FilterValueSchema = z.union([MetadataValueSchema, ValueOperatorObjectSchema]);

/**
 * Recursive shape: object whose keys are either:
 *   - metadata field names (no leading $) → FilterValue
 *   - $and / $or → array of MetadataFilter (recursive)
 * Other $-keys are rejected (EC-5).
 */
// Interface (not a type alias) so the `$not` single-nested-filter self-reference
// is legal — a bare `| MetadataFilter` in a type alias union is a circular
// reference (TS2456); an interface index signature permits the recursion.
export interface MetadataFilter {
  [key: string]: z.infer<typeof FilterValueSchema> | MetadataFilter[] | MetadataFilter | undefined;
}

function measureDepth(node: unknown, current = 0): number {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return current;
  let maxChild = current;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if ((k === '$and' || k === '$or') && Array.isArray(v)) {
      for (const item of v) {
        const d = measureDepth(item, current + 1);
        if (d > maxChild) maxChild = d;
      }
    } else if (k === '$not' && typeof v === 'object' && v !== null && !Array.isArray(v)) {
      // M4: `$not` is a nesting level — count it like $and/$or (depth + 1).
      const d = measureDepth(v, current + 1);
      if (d > maxChild) maxChild = d;
    } else if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
      const d = measureDepth(v, current);
      if (d > maxChild) maxChild = d;
    }
  }
  return maxChild;
}

function validateKeys(node: unknown): true | string {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return true;
  for (const k of Object.keys(node)) {
    if (k.startsWith('$')) {
      if (!TOP_LEVEL_OPERATORS.has(k)) {
        return `unknown filter operator at top level: ${k}`;
      }
    }
  }
  return true;
}

const RawMetadataFilterSchema: z.ZodType<MetadataFilter> = z.lazy(() =>
  z
    .record(
      z.string(),
      z.union([
        FilterValueSchema,
        z.array(RawMetadataFilterSchema), // for $and / $or
        RawMetadataFilterSchema, // for $not (single nested filter object)
      ]),
    )
    .superRefine((val, ctx) => {
      const keyCheck = validateKeys(val);
      if (keyCheck !== true) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: keyCheck });
      }
    }),
);

export const MetadataFilterSchema = RawMetadataFilterSchema.superRefine((val, ctx) => {
  const depth = measureDepth(val);
  if (depth > MAX_FILTER_DEPTH) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `filter_nesting_too_deep: depth ${depth} > max ${MAX_FILTER_DEPTH}`,
    });
  }
});
