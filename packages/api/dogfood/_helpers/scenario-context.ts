/**
 * ROADMAP-dogfood DF0 (T1.1) — the shared multi-surface scenario context.
 *
 * Extends the historical `{ baseUrl, fetch }` contract with the SDK client + the MCP
 * invoker so one scenario can drive a journey through raw HTTP, the SDK, and the MCP
 * protocol. Additive/backward-compatible (ADR D2): existing scenarios destructure only
 * `{ baseUrl, fetch }` and ignore the extra fields.
 */
import { RagClient } from '@usetheo/rag-sdk';

import { createMcpInvoker, type McpInvoker } from './mcp-invoker.js';

export interface ScenarioContext {
  readonly baseUrl: string;
  readonly fetch: typeof fetch;
  /** Real SDK client bound to the dogfood server (its own Bearer). */
  readonly sdk: RagClient;
  /** In-process MCP protocol invoker over the same SDK. */
  readonly mcp: McpInvoker;
}

/**
 * Assemble the multi-surface context (composition root, ADR D2). Constructs a real
 * `RagClient` + an in-process MCP invoker over it. No network at build time — the SDK is
 * only called when a scenario drives it; the MCP transports are in-memory.
 */
export async function buildScenarioContext(opts: {
  readonly baseUrl: string;
  readonly fetch: typeof fetch;
  readonly apiKey: string;
}): Promise<ScenarioContext> {
  const sdk = new RagClient({ apiKey: opts.apiKey, baseURL: opts.baseUrl });
  const mcp = await createMcpInvoker(sdk);
  return { baseUrl: opts.baseUrl, fetch: opts.fetch, sdk, mcp };
}
