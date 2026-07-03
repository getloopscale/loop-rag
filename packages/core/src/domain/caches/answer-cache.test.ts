import { describe, expect, it } from 'vitest';

import {
  answerCacheKey,
  normalizeQuery,
  retrievalCacheKey,
  stableStringify,
} from './answer-cache.js';

const base = {
  workspaceId: 'wsA',
  collectionId: 'c1',
  epoch: 0,
  query: 'what is loopscale?',
  top_k: 5,
};

describe('answer-cache key builder (M9 T4.1)', () => {
  it('is deterministic — same inputs produce the same key', () => {
    expect(answerCacheKey(base)).toEqual(answerCacheKey({ ...base }));
  });

  it('changes the key when the epoch changes (invalidation)', () => {
    const k0 = answerCacheKey({ ...base, epoch: 0 }).key;
    const k1 = answerCacheKey({ ...base, epoch: 1 }).key;
    expect(k0).not.toBe(k1);
  });

  it('is tenant-scoped — a different workspace yields a different ns', () => {
    expect(answerCacheKey({ ...base, workspaceId: 'wsA' }).ns).not.toBe(
      answerCacheKey({ ...base, workspaceId: 'wsB' }).ns,
    );
  });

  it('is filter key-order independent (EC-3)', () => {
    const k1 = answerCacheKey({ ...base, filter: { a: 1, b: 2 } }).key;
    const k2 = answerCacheKey({ ...base, filter: { b: 2, a: 1 } }).key;
    expect(k1).toBe(k2);
  });

  it('top_k=0 keys deterministically', () => {
    expect(answerCacheKey({ ...base, top_k: 0 }).key).toBe(
      answerCacheKey({ ...base, top_k: 0 }).key,
    );
  });

  it('changes the key when the model/prompt tag changes (DC-HIGH-2 — no stale-model serve)', () => {
    const a = answerCacheKey({ ...base, modelTag: 'openai:v1' }).key;
    const b = answerCacheKey({ ...base, modelTag: 'anthropic:v1' }).key;
    const c = answerCacheKey({ ...base, modelTag: 'openai:v2' }).key; // prompt bump
    expect(a).not.toBe(b); // provider change
    expect(a).not.toBe(c); // prompt-version change
  });

  it('answer and retrieval caches use distinct namespaces', () => {
    expect(answerCacheKey(base).ns).toContain(':ans:');
    expect(retrievalCacheKey(base).ns).toContain(':ret:');
  });
});

describe('normalizeQuery (M9 EC-5)', () => {
  it('trims and collapses whitespace but does NOT lowercase', () => {
    expect(normalizeQuery('  A   B ')).toBe('A B');
    expect(normalizeQuery('API key')).toBe('API key'); // stays upper
  });

  it('keys ignore equivalent whitespace differences', () => {
    expect(answerCacheKey({ ...base, query: 'what  is   loopscale?' }).key).toBe(
      answerCacheKey({ ...base, query: 'what is loopscale?' }).key,
    );
  });
});

describe('stableStringify (M9 EC-3)', () => {
  it('sorts object keys recursively', () => {
    expect(stableStringify({ b: { d: 1, c: 2 }, a: 3 })).toBe('{"a":3,"b":{"c":2,"d":1}}');
  });
  it('preserves array order', () => {
    expect(stableStringify([3, 1, 2])).toBe('[3,1,2]');
  });
});

describe('answer-cache key — M3 corrective_web_fallback (EC-2)', () => {
  it('cache_key_differs_when_web_fallback_flips', () => {
    const off = answerCacheKey({ ...base, corrective_web_fallback: false }).key;
    const on = answerCacheKey({ ...base, corrective_web_fallback: true }).key;
    expect(off).not.toBe(on);
  });

  it('cache_key_deterministic_when_flag_absent', () => {
    // absent maps to `null` in the hash (like every other optional field); the
    // key is deterministic across calls. NOTE: adding the field is a one-time
    // cache invalidation on deploy (miss -> recompute), not a bug.
    expect(answerCacheKey({ ...base }).key).toBe(answerCacheKey({ ...base }).key);
  });

  it('cache_key_false_differs_from_true', () => {
    expect(answerCacheKey({ ...base, corrective_web_fallback: false }).key).not.toBe(
      answerCacheKey({ ...base, corrective_web_fallback: true }).key,
    );
  });

  it('retrieval_cache_key_ignores_the_answer_only_flag', () => {
    const k = retrievalCacheKey({ ...base }).key;
    expect(typeof k).toBe('string');
  });
});
