import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * EC-1 (plan T4.1): a stdio MCP server speaks JSON-RPC over stdout. ANY write to
 * stdout (console.log / process.stdout.write) corrupts the protocol stream. This
 * contract greps the whole src/ tree and fails if any such call exists — the
 * transport owns stdout; diagnostics go to stderr (console.error).
 */
const SRC = fileURLToPath(new URL('../../src', import.meta.url));

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsFiles(full));
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('no stdout pollution (EC-1)', () => {
  it('contains no console.log or process.stdout.write in src/**', () => {
    const offenders: string[] = [];
    for (const file of tsFiles(SRC)) {
      const body = readFileSync(file, 'utf8');
      if (/\bconsole\.log\s*\(/.test(body) || /\bprocess\.stdout\.write\s*\(/.test(body)) {
        offenders.push(file);
      }
    }
    expect(offenders, `stdout writes found in: ${offenders.join(', ')}`).toEqual([]);
  });
});
