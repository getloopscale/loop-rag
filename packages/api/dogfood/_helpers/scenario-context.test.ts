import { RagClient } from '@usetheo/rag-sdk';
import { describe, expect, it } from 'vitest';

import { buildScenarioContext } from './scenario-context.js';

describe('multi-surface scenario context (DF0 T1.2)', () => {
  it('test_build_scenario_context_exposes_all_surfaces', async () => {
    const ctx = await buildScenarioContext({
      baseUrl: 'http://127.0.0.1:1',
      fetch: globalThis.fetch,
      apiKey: 'dogfood-key',
    });
    try {
      expect(ctx.baseUrl).toBe('http://127.0.0.1:1');
      expect(ctx.sdk).toBeInstanceOf(RagClient);
      expect(typeof ctx.mcp.callTool).toBe('function');
    } finally {
      await ctx.mcp.dispose();
    }
  });
});
