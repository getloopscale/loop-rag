import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { SERVER_VERSION } from '../../src/server.js';

/**
 * Contract: the package manifest declares the MCP SDK + workspace SDK deps,
 * is ESM, ships a bin, and has the standard script set (plan T1.1).
 */
describe('looprag-mcp package shape', () => {
  const pkg = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
  ) as {
    name: string;
    version: string;
    type: string;
    bin?: Record<string, string>;
    dependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };

  it('declares @modelcontextprotocol/sdk as a runtime dependency', () => {
    expect(pkg.dependencies?.['@modelcontextprotocol/sdk']).toBeDefined();
  });

  it('depends on the workspace looprag', () => {
    expect(pkg.dependencies?.['looprag']).toBe('workspace:*');
  });

  it('tells the client the version of the package', () => {
    expect(SERVER_VERSION).toBe(pkg.version);
  });

  it('is an ESM package', () => {
    expect(pkg.type).toBe('module');
  });

  it('exposes a bin entrypoint', () => {
    expect(pkg.bin).toBeDefined();
    expect(Object.keys(pkg.bin ?? {}).length).toBeGreaterThan(0);
  });

  it('has the standard typecheck/lint/test/build scripts', () => {
    for (const s of ['typecheck', 'lint', 'test', 'build']) {
      expect(pkg.scripts?.[s], `script ${s}`).toBeDefined();
    }
  });
});
