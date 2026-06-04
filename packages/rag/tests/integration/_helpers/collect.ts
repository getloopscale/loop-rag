/**
 * Shared async-iterable collector for integration tests.
 *
 * Extracted from R1.1 review F-tests-1 (MAJOR finding 2026-06-03). The 5
 * loader integration tests each defined an inline `collect()` helper —
 * pure duplication. Generic over `T` so chunker tests (R1.2) can reuse
 * without re-declaration.
 */
export async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}
