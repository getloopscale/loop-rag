import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { TOOL_NAMES } from '../../src/tools.js';

/**
 * Drift guard (plan T5.1, mirrors M4's parity test): the canonical tool set in
 * code MUST match the tools documented in the README table. If they diverge,
 * one was added/removed without updating the other.
 */
describe('tool-set parity (code ↔ README)', () => {
  it('every canonical tool is documented in the README', () => {
    const readme = readFileSync(fileURLToPath(new URL('../../README.md', import.meta.url)), 'utf8');
    for (const name of TOOL_NAMES) {
      expect(readme, `README missing tool \`${name}\``).toContain(`\`${name}\``);
    }
  });

  it('the README documents no tool outside the canonical set', () => {
    // Extract `code`-quoted identifiers from the README's Tools table rows.
    const readme = readFileSync(fileURLToPath(new URL('../../README.md', import.meta.url)), 'utf8');
    const documented = new Set<string>();
    for (const m of readme.matchAll(/^\|\s*`([a-z_]+)`\s*\|/gm)) {
      if (m[1] !== undefined) documented.add(m[1]);
    }
    for (const name of documented) {
      expect([...TOOL_NAMES], `README documents unknown tool \`${name}\``).toContain(name);
    }
  });
});
