/**
 * Slice slugs that exercise the Postgres-backed CollectionsRepository.
 *
 * Single source of truth shared between:
 *   - `dogfood/runner.ts` — preflight DOGFOOD_BLOCKED when slug in this
 *     set but `LOOPKNOWLEDGE_PG_URI` is unset (H6 absorbed).
 *   - `dogfood/scenarios/s001-collection-crud/scenario.ts` — sub-case 9
 *     env-gate for the persistence_roundtrip_pg assertion.
 *
 * F-arch-pass2-7 absorbed: previously the runner had `new Set(['r4-api-collections-pg'])`
 * AND scenario.ts had `process.env['SLICE_SLUG'] !== 'r4-api-collections-pg'`.
 * Two sources of truth would have drifted apart when R4.1.3+ pg-bound
 * slices arrive. Adding a slug now is a single-file edit here.
 */
export const PG_BOUND_SLUGS = new Set<string>([
  'r4-api-collections-pg',
  'r4-api-documents',
]);

export function isPgBoundSlug(slug: string | undefined): boolean {
  return slug !== undefined && PG_BOUND_SLUGS.has(slug);
}
