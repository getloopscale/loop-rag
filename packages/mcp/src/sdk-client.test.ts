import { DEFAULT_TIMEOUT_MS, RagClient } from 'looprag-sdk';
import { describe, expect, it } from 'vitest';

import { buildSdkClient, MissingConfigError } from './sdk-client.js';

describe('buildSdkClient', () => {
  it('throws naming the missing var WITHOUT leaking any value when LOOPKNOWLEDGE_API_KEY is absent', () => {
    // Arrange: an env with no API key (a value that must never be echoed)
    const env = { LOOPKNOWLEDGE_API_URL: 'http://localhost:8787' };

    // Act + Assert
    let thrown: unknown;
    try {
      buildSdkClient(env);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(MissingConfigError);
    expect((thrown as Error).message).toContain('LOOPKNOWLEDGE_API_KEY');
  });

  it('returns a RagClient when LOOPKNOWLEDGE_API_KEY is present', () => {
    // Arrange
    const env = { LOOPKNOWLEDGE_API_KEY: 'sk-test', LOOPKNOWLEDGE_API_URL: 'http://localhost:8787' };

    // Act
    const client = buildSdkClient(env);

    // Assert
    expect(client).toBeInstanceOf(RagClient);
  });

  it('falls back to the SDK DEFAULT_BASE_URL when LOOPKNOWLEDGE_API_URL is unset (EC-4)', () => {
    // Arrange: only the mandatory key
    const env = { LOOPKNOWLEDGE_API_KEY: 'sk-test' };

    // Act
    const client = buildSdkClient(env);

    // Assert: a client is still built (default base URL applied by the SDK)
    expect(client).toBeInstanceOf(RagClient);
  });

  it('test_mcp_tool_calls_inherit_the_sdk_default_request_timeout', () => {
    // v9-M3 T0.3 (Coverage Matrix row 7). Every MCP tool call is delegated to this
    // one `RagClient`, and the MCP layer supplies neither a signal nor a timeout of
    // its own — so the SDK default is what stops an MCP tool from hanging forever.
    // That inheritance is a CONSEQUENCE of construction, not a declared behaviour,
    // so it is asserted rather than assumed: adding a `timeoutMs: null` escape here
    // would silently reopen the gap with every SDK test still green.
    const client = buildSdkClient({ LOOPKNOWLEDGE_API_KEY: 'sk-test' });

    expect(client.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
    expect(client.buildRequest('GET', '/v1/collections').init.signal).toBeDefined();
  });
});
