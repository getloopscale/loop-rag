import { describe, expect, it } from 'vitest';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { fixturePath } from '../_helpers/fixtures.js';

async function totalSize(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true });
  let sum = 0;
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) sum += await totalSize(full);
    else if (e.isFile()) sum += (await stat(full)).size;
  }
  return sum;
}

describe('fixture directory size guard (EC-8)', () => {
  it('fixture directory total size remains under 1MB', async () => {
    const root = fixturePath('');
    const total = await totalSize(root);
    expect(total).toBeLessThan(1_048_576);
  });
});
