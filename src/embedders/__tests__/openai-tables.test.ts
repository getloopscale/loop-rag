import { describe, expect, expectTypeOf, it } from 'vitest';

import type { TiktokenEncoding } from 'tiktoken';

import {
  MODEL_TO_DIMENSIONS,
  MODEL_TO_MAX_INPUT_TOKENS,
  MODEL_TO_TOKENIZER,
  type OpenAIEmbeddingModel,
} from '../openai-tables.js';

describe('openai-tables (T1.3 / T0.3 promoted)', () => {
  it('MODEL_TO_DIMENSIONS matches r2r openai.py:27-31 (Blueprint Q5)', () => {
    expect(MODEL_TO_DIMENSIONS['text-embedding-3-small']).toEqual([512, 1536]);
    expect(MODEL_TO_DIMENSIONS['text-embedding-3-large']).toEqual([
      256, 1024, 3072,
    ]);
  });

  it('MODEL_TO_TOKENIZER is cl100k_base for every supported model', () => {
    for (const [, encoding] of Object.entries(MODEL_TO_TOKENIZER)) {
      expect(encoding).toBe('cl100k_base');
    }
  });

  it('R1.4 EC-7: MODEL_TO_TOKENIZER[model] narrows to TiktokenEncoding (no cast)', () => {
    // Type-level probe — if the satisfies clause was `string` instead of
    // `TiktokenEncoding`, this assignment would require an `as TiktokenEncoding`
    // cast or fail typecheck. The narrowing is what `createOpenAIEmbedder`
    // relies on to pick the encoding without hardcoding the literal.
    const enc: TiktokenEncoding = MODEL_TO_TOKENIZER['text-embedding-3-small'];
    expect(enc).toBe('cl100k_base');
    expectTypeOf(MODEL_TO_TOKENIZER['text-embedding-3-small']).toMatchTypeOf<TiktokenEncoding>();
  });

  it('EC-2: MODEL_TO_MAX_INPUT_TOKENS = 8191 for both 3-small and 3-large', () => {
    expect(MODEL_TO_MAX_INPUT_TOKENS['text-embedding-3-small']).toBe(8191);
    expect(MODEL_TO_MAX_INPUT_TOKENS['text-embedding-3-large']).toBe(8191);
  });

  it('all three tables cover exactly the same set of models', () => {
    const dimKeys = Object.keys(MODEL_TO_DIMENSIONS).sort();
    const tokKeys = Object.keys(MODEL_TO_TOKENIZER).sort();
    const maxKeys = Object.keys(MODEL_TO_MAX_INPUT_TOKENS).sort();
    expect(tokKeys).toEqual(dimKeys);
    expect(maxKeys).toEqual(dimKeys);
  });

  it('every dimension list contains at least one entry (default = last)', () => {
    for (const dims of Object.values(MODEL_TO_DIMENSIONS)) {
      expect(dims.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('OpenAIEmbeddingModel type is structurally narrow (compile probe)', () => {
    const models: OpenAIEmbeddingModel[] = [
      'text-embedding-3-small',
      'text-embedding-3-large',
    ];
    expect(models).toHaveLength(2);
  });
});
