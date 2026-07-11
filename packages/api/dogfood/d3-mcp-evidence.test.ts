/**
 * ROADMAP-dogfood DF3 (T2.1) — evidence guard: the MCP scenario drives the injected
 * invoker (ctx.mcp) and references all five MCP tool names.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const TOOLS = ['create_collection', 'list_collections', 'ingest_document', 'retrieve', 'ask'] as const;

describe('DF3 MCP dogfood evidence', () => {
  it('test_mcp_scenario_calls_all_tools', () => {
    const src = readFileSync(
      fileURLToPath(new URL('./scenarios/s013-mcp-tools/scenario.ts', import.meta.url)),
      'utf8',
    );
    expect(src).toContain('ctx.mcp.callTool');
    for (const tool of TOOLS) expect(src, `tool ${tool} referenced`).toContain(tool);
  });
});
