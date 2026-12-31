import type * as Tiktoken from 'tiktoken';
import { get_encoding } from 'tiktoken';
import { expect, it, vi } from 'vitest';

import { createTiktokenTokenizer } from './tiktoken-tokenizer.js';

vi.mock('tiktoken', async (original) => {
  const real = await original<typeof Tiktoken>();
  return { ...real, get_encoding: vi.fn(real.get_encoding) };
});

it('builds the table of an encoding once, however many tokenizers ask for it', () => {
  const first = createTiktokenTokenizer();
  const second = createTiktokenTokenizer({ encoding: 'cl100k_base' });
  const other = createTiktokenTokenizer({ encoding: 'o200k_base' });

  // Building it takes tens of milliseconds, and the worker makes tokenizers for each document.
  expect(get_encoding).toHaveBeenCalledTimes(2);

  first.dispose?.();
  expect(() => first.encode('text')).toThrow('tokenizer disposed');
  expect(second.decode(second.encode('política'))).toBe('política');
  expect(other.decode(other.encode('política'))).toBe('política');
});

it('reads the name of a special token as any other text, because a document can write about one', () => {
  const tokenizer = createTiktokenTokenizer();
  const text = 'The model stops at <|endoftext|> and nothing follows.';

  expect(tokenizer.decode(tokenizer.encode(text))).toBe(text);
});
