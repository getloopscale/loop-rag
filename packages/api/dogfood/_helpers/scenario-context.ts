/**
 * ROADMAP-dogfood DF0 (T1.1) — the shared multi-surface scenario context.
 *
 * Extends the historical `{ baseUrl, fetch }` contract with the SDK client + the MCP
 * invoker so one scenario can drive a journey through raw HTTP, the SDK, and the MCP
 * protocol. Additive/backward-compatible (ADR D2): existing scenarios destructure only
 * `{ baseUrl, fetch }` and ignore the extra fields.
 */
import type { RagClient } from '@usetheo/rag-sdk';

import type { McpInvoker } from './mcp-invoker.js';

export interface ScenarioContext {
  readonly baseUrl: string;
  readonly fetch: typeof fetch;
  /** Real SDK client bound to the dogfood server (its own Bearer). */
  readonly sdk: RagClient;
  /** In-process MCP protocol invoker over the same SDK. */
  readonly mcp: McpInvoker;
}
