import { describe, expect, it } from 'vitest';

import { ParamBuilder } from './_internal/param-builder.js';
import { composeFilter, SUPPORTED_OPERATORS } from './filter-composer.js';
import { RetrieverError } from './types.js';

const b = (): ParamBuilder => new ParamBuilder();

describe('$contains operator (M24 — okf_tags jsonb array membership)', () => {
  it('is a supported operator', () => {
    expect(SUPPORTED_OPERATORS).toContain('$contains');
  });

  it('composes jsonb array/key membership for a tags array field', () => {
    const { where } = composeFilter({ okf_tags: { $contains: 'revenue' } }, b());
    expect(where).toContain('jsonb_exists((d.metadata || c.metadata)->');
  });

  it('leaves scalar equality (okf_type) on the text-extract path', () => {
    const { where } = composeFilter({ okf_type: 'metric' }, b());
    expect(where).toContain('(d.metadata || c.metadata)->>');
  });

  it('rejects a non-string $contains value with a typed error', () => {
    expect(() => composeFilter({ okf_tags: { $contains: 123 as unknown as string } }, b())).toThrow(RetrieverError);
  });
});
