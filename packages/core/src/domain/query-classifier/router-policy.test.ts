import { describe, expect, it } from 'vitest';

import { routerPolicy } from './router-policy.js';

describe('routerPolicy (ROADMAP-v7 M2)', () => {
  it('test_router_policy_maps_each_class_to_its_strategy', () => {
    expect(routerPolicy('global_sensemaking')).toBe('global');
    expect(routerPolicy('multi_hop')).toBe('graph');
    expect(routerPolicy('local_fact')).toBe('hybrid');
  });
});
