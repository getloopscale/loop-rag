/**
 * M7 multi-provider — selectEmbedder Cohere branch.
 * Mocks the embedder factories to assert env routing.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('looprag/embedders', () => ({
  createCohereEmbedder: vi.fn(() => ({ tag: 'cohere', provider: 'cohere', model: 'x', embed: vi.fn(), embedBatch: vi.fn() })),
  createOpenAIEmbedder: vi.fn(() => ({ tag: 'openai', provider: 'openai', model: 'x', embed: vi.fn(), embedBatch: vi.fn() })),
  createStubEmbedder: vi.fn(() => ({ tag: 'stub', provider: 'stub', model: 'stub', embed: vi.fn(), embedBatch: vi.fn() })),
}));
vi.mock('looprag/contract/_shared', () => ({ DEFAULT_EMBEDDING_DIM: 1536 }));

import { selectEmbedder } from './embedder-selection.js';

const tag = (e: unknown): string => (e as { tag: string }).tag;

describe('selectEmbedder — M7 Cohere branch', () => {
  it('selects Cohere when LOOPKNOWLEDGE_EMBEDDER_PROVIDER=cohere and COHERE_API_KEY is set', () => {
    const picked = selectEmbedder({
      env: { LOOPKNOWLEDGE_EMBEDDER_PROVIDER: 'cohere', COHERE_API_KEY: 'co-key', OPENAI_API_KEY: 'sk-oai' },
    });
    expect(tag(picked)).toBe('cohere');
  });

  it('falls back to OpenAI (default preserved) when LOOPKNOWLEDGE_EMBEDDER_PROVIDER is unset', () => {
    const picked = selectEmbedder({ env: { OPENAI_API_KEY: 'sk-oai', COHERE_API_KEY: 'co-key' } });
    expect(tag(picked)).toBe('openai');
  });

  it('falls back to OpenAI when cohere is requested but COHERE_API_KEY is missing', () => {
    const picked = selectEmbedder({ env: { LOOPKNOWLEDGE_EMBEDDER_PROVIDER: 'cohere', OPENAI_API_KEY: 'sk-oai' } });
    expect(tag(picked)).toBe('openai');
  });

  it('falls back to stub when no provider keys are present', () => {
    const picked = selectEmbedder({ env: {} });
    expect(tag(picked)).toBe('stub');
  });

  it('explicit injection wins over the cohere env branch', () => {
    const explicit = { tag: 'explicit', provider: 'openai', model: 'x', embed: vi.fn(), embedBatch: vi.fn() } as never;
    const picked = selectEmbedder({
      explicit,
      env: { LOOPKNOWLEDGE_EMBEDDER_PROVIDER: 'cohere', COHERE_API_KEY: 'co-key' },
    });
    expect(picked).toBe(explicit);
  });
});
