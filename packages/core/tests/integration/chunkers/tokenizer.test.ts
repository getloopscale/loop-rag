import { describe, expect, it } from 'vitest';

import { ChunkerError } from '../../../src/domain/chunkers/types.js';
import { createTiktokenTokenizer } from '../../../src/domain/chunkers/tiktoken-tokenizer.js';

describe('createTiktokenTokenizer (T1.2)', () => {
  it('EC-5: WASM init works in ESM Node 20 (cl100k_base default)', () => {
    const tok = createTiktokenTokenizer();
    const tokens = tok.encode('hello world');
    expect(tokens.length).toBeGreaterThan(0);
    tok.dispose?.();
  });

  it('encode then decode returns original ASCII text', () => {
    const tok = createTiktokenTokenizer();
    const original = 'The quick brown fox jumps over the lazy dog';
    const tokens = tok.encode(original);
    const back = tok.decode(tokens);
    expect(back).toBe(original);
    tok.dispose?.();
  });

  it('encode then decode roundtrips UTF-8 unicode (pão de queijo)', () => {
    const tok = createTiktokenTokenizer();
    const original = 'pão de queijo é uma receita brasileira';
    const tokens = tok.encode(original);
    const back = tok.decode(tokens);
    expect(back).toBe(original);
    tok.dispose?.();
  });

  it('default encoding cl100k_base yields different token count than o200k_base for same input', () => {
    const tokCl = createTiktokenTokenizer({ encoding: 'cl100k_base' });
    const tokO200k = createTiktokenTokenizer({ encoding: 'o200k_base' });
    const text =
      'tokenizer-comparison-string-with-some-uncommon-bigrams-and-punctuation!?';
    const a = tokCl.encode(text);
    const b = tokO200k.encode(text);
    expect(a).not.toEqual(b);
    tokCl.dispose?.();
    tokO200k.dispose?.();
  });

  it('encode after dispose throws ChunkerError with method context', () => {
    const tok = createTiktokenTokenizer();
    tok.dispose?.();
    expect(() => tok.encode('x')).toThrowError(ChunkerError);
    try {
      tok.encode('x');
    } catch (err) {
      expect(err).toBeInstanceOf(ChunkerError);
      expect((err as ChunkerError).message).toBe('tokenizer disposed');
      expect((err as ChunkerError).context).toEqual({ method: 'encode' });
    }
  });

  it('decode after dispose throws ChunkerError', () => {
    const tok = createTiktokenTokenizer();
    tok.dispose?.();
    expect(() => tok.decode([1, 2, 3])).toThrowError(ChunkerError);
  });

  it('dispose is idempotent (calling twice does not throw)', () => {
    const tok = createTiktokenTokenizer();
    tok.dispose?.();
    expect(() => tok.dispose?.()).not.toThrow();
  });

  it('EC-7: dispose during in-flight encode loop — pending encodes complete OR throw, no segfault', () => {
    const tok = createTiktokenTokenizer();
    const results: Array<{ ok: true; len: number } | { ok: false; err: unknown }> =
      [];
    for (let i = 0; i < 50; i++) {
      try {
        const tokens = tok.encode(`iteration ${i} payload`);
        results.push({ ok: true, len: tokens.length });
        if (i === 25) tok.dispose?.();
      } catch (err) {
        results.push({ ok: false, err });
      }
    }
    // First 26 (i=0..25) succeed; from i=26 onward all throw ChunkerError
    expect(results[0]).toEqual({ ok: true, len: expect.any(Number) });
    expect(results[25]).toEqual({ ok: true, len: expect.any(Number) });
    expect(results[26]?.ok).toBe(false);
    expect(results[49]?.ok).toBe(false);
    for (let i = 26; i < 50; i++) {
      const r = results[i];
      if (r && !r.ok) expect(r.err).toBeInstanceOf(ChunkerError);
    }
  });
});
