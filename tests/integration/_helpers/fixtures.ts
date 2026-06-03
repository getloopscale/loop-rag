import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Resolve a path relative to `tests/integration/loaders/fixtures/`.
 *
 * ESM-safe replacement for the legacy `__dirname` pattern (Node 20 ESM does
 * not provide `__dirname` / `__filename`). Per plan r1-1-loaders v1.1 EC-1.
 */
export function fixturePath(rel: string): string {
  return resolve(here, '..', 'loaders', 'fixtures', rel);
}
