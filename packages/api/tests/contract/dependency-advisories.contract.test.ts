/**
 * The lockfile resolves no package below the version that fixes a HIGH or CRITICAL advisory
 * the image gate (Trivy in publish.yml) would block on. Each floor names the issue that set it.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const LOCKFILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../pnpm-lock.yaml');

const ADVISORY_FLOORS: Readonly<Record<string, string>> = {
  // 17 HIGH in 7.5.21, fixed in 8.0.0 to 8.0.2 (#281).
  tar: '8.0.2',
  // 1 CRITICAL and 2 HIGH in 7.0.6, fixed in 7.1.0 and 7.1.1 (#281).
  'cross-spawn': '7.1.1',
  // HIGH GHSA-mrhx-c7xc-m3w5 (memory exhaustion on oversized constrained collections) below
  // 4.6.6, with no fix in 3.x; the public packages and the server import it (#297).
  zod: '4.6.6',
};

function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] => v.split(/[.+-]/u).slice(0, 3).map((part) => Number.parseInt(part, 10));
  const [pa, pb] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** `name@version` keys of the lockfile's `packages:` section. */
function lockedPackages(): { name: string; version: string }[] {
  const text = readFileSync(LOCKFILE, 'utf8');
  const section = text.slice(text.indexOf('\npackages:\n'), text.indexOf('\nsnapshots:\n'));
  return [...section.matchAll(/^ {2}'?((?:@[^@/\s]+\/)?[^@\s']+)@([^:'(\s]+)'?:/gmu)].map((m) => ({
    name: m[1] ?? '',
    version: m[2] ?? '',
  }));
}

describe('dependency advisories', () => {
  it('reads the packages section of the lockfile', () => {
    expect(lockedPackages().length).toBeGreaterThan(100);
  });

  it('resolves no package below its advisory floor', () => {
    const below = lockedPackages()
      .filter(({ name, version }) => {
        const floor = ADVISORY_FLOORS[name];
        return floor !== undefined && compareVersions(version, floor) < 0;
      })
      .map(({ name, version }) => `${name}@${version} < ${ADVISORY_FLOORS[name]}`);
    expect(below).toEqual([]);
  });
});
