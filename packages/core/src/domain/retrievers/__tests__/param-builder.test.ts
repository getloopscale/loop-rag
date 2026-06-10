import { describe, expect, it } from 'vitest';

import { ParamBuilder } from '../_internal/param-builder.js';
import { recordScenarioPass } from '../../../../tests/_helpers/dogfood-evidence.js';
import { SCENARIO_TITLES } from '../../../../tests/_helpers/scenario-titles.js';

describe('ParamBuilder (R1.4.x T2.1)', () => {
  it('T2.1 ParamBuilder_bind_returns_placeholder_and_pushes_value', () => {
    // Locked title for scenario #6 of the T4.1 dogfood gate.
    const b = new ParamBuilder();
    const ph = b.bind('hello');
    expect(ph).toBe('$1');
    expect(b.getParams()).toEqual(['hello']);
    expect(b.getCount()).toBe(1);
    recordScenarioPass(
      SCENARIO_TITLES.T2_1_ParamBuilder_bind_returns_placeholder_and_pushes_value,
    );
  });

  it('ParamBuilder_increments_placeholder_per_bind', () => {
    const b = new ParamBuilder();
    expect(b.bind('a')).toBe('$1');
    expect(b.bind(42)).toBe('$2');
    expect(b.bind(null)).toBe('$3');
    expect(b.getCount()).toBe(3);
  });

  it('ParamBuilder_getParams_returns_ordered_defensive_copy', () => {
    const b = new ParamBuilder();
    b.bind('a');
    b.bind('b');
    const snapshot = b.getParams();
    expect(snapshot).toEqual(['a', 'b']);
    // Mutating the returned array must NOT affect internal state.
    snapshot.push('c');
    expect(b.getCount()).toBe(2);
    expect(b.getParams()).toEqual(['a', 'b']);
  });

  it('ParamBuilder_starts_empty', () => {
    const b = new ParamBuilder();
    expect(b.getCount()).toBe(0);
    expect(b.getParams()).toEqual([]);
  });

  it('ParamBuilder_accepts_unknown_values_no_validation (EC-8)', () => {
    // EC-8: callers may pass any value; helper does NOT validate. Upstream
    // RetrieveParamsSchema.parse() guarantees no undefined; binding it here
    // does not throw — the pg driver raises at query time.
    const b = new ParamBuilder();
    expect(() => b.bind(undefined)).not.toThrow();
    expect(() => b.bind({ nested: true })).not.toThrow();
    expect(() => b.bind([1, 2, 3])).not.toThrow();
    expect(b.getCount()).toBe(3);
  });
});
