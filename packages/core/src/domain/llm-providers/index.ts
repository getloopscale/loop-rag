/**
 * Public barrel for `looprag-core/llm-providers`.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T1.4 + blueprint D2. Ships the
 * `LlmProvider` DIP interface + factories: `createStubLlmProvider`
 * (CI/deterministic testing), `createOpenAILlmProvider`, and (M7
 * multi-provider) `createAnthropicLlmProvider` — all for production use.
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
export { createOpenAILlmProvider, OPENAI_DEFAULT_MODEL } from './openai-llm-provider.js';
export type {
  OpenAILlmProviderOptions,
  OpenAIChatClient,
} from './openai-llm-provider.js';

// Anthropic provider (production) — M7 multi-provider
export { ANTHROPIC_DEFAULT_MODEL, createAnthropicLlmProvider } from './anthropic-llm-provider.js';
export type {
  AnthropicLlmProviderOptions,
  AnthropicMessagesClient,
} from './anthropic-llm-provider.js';

// ADR 0007 — a caller of this subpath must be able to `instanceof` the typed
// failure this subpath can throw, without reaching into `_internal/`.
export { OptionalDependencyMissingError } from '../_internal/load-optional-module.js';
