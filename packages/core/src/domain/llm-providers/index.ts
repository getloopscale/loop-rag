/**
 * Public barrel for `@usetheo/rag/llm-providers`.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T1.4 + blueprint D2. Ships R1.5
 * MVP: `LlmProvider` DIP interface + 2 factories (`createStubLlmProvider`
 * for CI/deterministic testing + `createOpenAILlmProvider` for production).
 * `createAnthropicLlmProvider` DEFERRED to R1.5.x per Rule 11 YAGNI.
 */

// Core contract
export type {
  LlmDelta,
  LlmProvider,
  Message,
  GenerateOptions,
  LlmResponse,
} from './types.js';
export { LlmProviderError } from './types.js';

// Stub provider (CI/testing)
export { createStubLlmProvider } from './stub-llm-provider.js';
export type { StubLlmProviderOptions } from './stub-llm-provider.js';

// OpenAI provider (production)
export { createOpenAILlmProvider } from './openai-llm-provider.js';
export type {
  OpenAILlmProviderOptions,
  OpenAIChatClient,
} from './openai-llm-provider.js';

// Anthropic provider (production) — M7 multi-provider
export { createAnthropicLlmProvider } from './anthropic-llm-provider.js';
export type {
  AnthropicLlmProviderOptions,
  AnthropicMessagesClient,
} from './anthropic-llm-provider.js';
