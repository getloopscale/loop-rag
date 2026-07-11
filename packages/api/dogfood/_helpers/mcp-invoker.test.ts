import type { RagClient } from '@usetheo/rag-sdk';
import { describe, expect, it } from 'vitest';

import { createMcpInvoker } from './mcp-invoker.js';

/** A stub SDK client whose collections.list returns a known page — proves the invoker
 * drives a real MCP round-trip (tool → SDK), not a mock of the transport. */
function stubSdk(): RagClient {
  return {
    collections: {
      list: async () => ({ items: [{ id: 'col_stub1', name: 'Stub One' }] }),
    },
  } as unknown as RagClient;
}

describe('dogfood MCP invoker (DF0 T1.1)', () => {
  it('mcp_invoker_lists_and_calls_tools_over_in_memory_transport', async () => {
    const invoker = await createMcpInvoker(stubSdk());
    try {
      const res = await invoker.callTool('list_collections', {});
      const text = (res.content?.[0] as { text?: string } | undefined)?.text ?? '';
      expect(text).toContain('col_stub1');
      expect(text).toContain('Stub One');
    } finally {
      await invoker.dispose();
    }
  });

  it('mcp_invoker_dispose_closes_the_client', async () => {
    const invoker = await createMcpInvoker(stubSdk());
    await invoker.dispose();
    await expect(invoker.callTool('list_collections', {})).rejects.toBeDefined();
  });
});
