/**
 * r4-api-rate-limiting T1.1 — sliding-window counter unit tests.
 */
import { describe, expect, it } from 'vitest';

import { createSlidingWindowCounter } from './rate-limit.js';

describe('createSlidingWindowCounter (r4-api-rate-limiting T1.1)', () => {
  it('allows requests under the limit', () => {
    const counter = createSlidingWindowCounter(3);
    expect(counter.check('k')).toBe(true);
    expect(counter.check('k')).toBe(true);
    expect(counter.check('k')).toBe(true);
  });

  it('blocks requests at the limit', () => {
    const counter = createSlidingWindowCounter(2);
    expect(counter.check('k')).toBe(true);
    expect(counter.check('k')).toBe(true);
    expect(counter.check('k')).toBe(false); // 3rd request blocked
  });

  it('isolates keys independently', () => {
    const counter = createSlidingWindowCounter(1);
    expect(counter.check('a')).toBe(true);
    expect(counter.check('a')).toBe(false);
    expect(counter.check('b')).toBe(true); // different key
  });

  it('retryAfterSeconds returns positive value when blocked', () => {
    const counter = createSlidingWindowCounter(1);
    counter.check('k');
    counter.check('k'); // blocked
    const retry = counter.retryAfterSeconds('k');
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(60);
  });

  it('retryAfterSeconds returns 0 for unknown key', () => {
    const counter = createSlidingWindowCounter(5);
    expect(counter.retryAfterSeconds('unknown')).toBe(0);
  });
});
