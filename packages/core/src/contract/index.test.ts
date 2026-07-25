/**
 * Contract-barrel parity guard (milestone v9-M0, T1.2 / ADR D3).
 *
 * The barrel exported 8 of 9 slice directories; `connector/` was omitted with no
 * rationale in the code or the git history, which is what pushed MCP to the deep
 * `@usetheo/rag/contract/connector` subpath in the first place.
 *
 * The expected set is DERIVED FROM DISK, never hard-coded: a hand-maintained list is
 * exactly the failure mode the blueprint's cautionary example documents (it silently
 * stopped covering new members). A tenth slice added tomorrow fails this test until it
 * is exported.
 *
 * NOTE (ADR D3): closing this omission is HYGIENE. It is NOT the BND-1 remedy — with
 * the barrel complete, `@usetheo/rag` would still have been absent from MCP's manifest
 * and the runtime failure would have reproduced identically. T1.1 is the remedy.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as contract from './index.js';

const CONTRACT_DIR = dirname(fileURLToPath(import.meta.url));

function sliceDirectoriesOnDisk(): string[] {
  return readdirSync(CONTRACT_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(CONTRACT_DIR, e.name, 'index.ts')))
    .map((e) => e.name)
    .sort();
}

function exportedSlicesInBarrel(): string[] {
  const barrel = readFileSync(join(CONTRACT_DIR, 'index.ts'), 'utf8');
  return [...barrel.matchAll(/export \* from '\.\/([^/]+)\/index\.js';/gu)].map((m) => m[1] ?? '').sort();
}

describe('contract barrel exports every slice on disk', () => {
  it('re-exports every slice directory that has an index.ts', () => {
    // Derived from the filesystem on both sides — this is a drift guard, not a checklist.
    expect(exportedSlicesInBarrel()).toEqual(sliceDirectoriesOnDisk());
  });

  it('includes `_shared`, without special-casing the underscore prefix', () => {
    expect(sliceDirectoriesOnDisk()).toContain('_shared');
    expect(exportedSlicesInBarrel()).toContain('_shared');
  });

  it('surfaces CONNECTOR_PROVIDERS through the barrel', () => {
    expect(contract.CONNECTOR_PROVIDERS).toBeDefined();
    expect(Array.isArray(contract.CONNECTOR_PROVIDERS)).toBe(true);
  });

  it('has no export name colliding across two slices', () => {
    // `export *` silently drops an ambiguous name in some toolchains and errors in
    // others; either way a future slice reusing a name must fail loudly here.
    const origins = new Map<string, string[]>();
    for (const slice of sliceDirectoriesOnDisk()) {
      const text = readFileSync(join(CONTRACT_DIR, slice, 'index.ts'), 'utf8');
      for (const match of text.matchAll(/export (?:\*|\{[^}]*\}) from '\.\/([^']+)'/gu)) {
        origins.set(match[0], [...(origins.get(match[0]) ?? []), slice]);
      }
    }
    const duplicated = [...origins.entries()].filter(([, slices]) => new Set(slices).size > 1);

    expect(duplicated).toEqual([]);
  });
});
