import { describe, expect, it } from 'vitest';

import { extractContentType } from '../../../src/domain/retrievers/_internal/content-type.js';

describe('extractContentType (M10 T3.1 — chunk content-type resolution)', () => {
  it('test_defaults_to_text_when_metadata_absent', () => {
    expect(extractContentType(undefined)).toBe('text');
    expect(extractContentType(null)).toBe('text');
    expect(extractContentType({})).toBe('text');
  });

  it('test_sources_string_content_type_from_metadata', () => {
    expect(extractContentType({ content_type: 'table' })).toBe('table');
    expect(extractContentType({ content_type: 'image' })).toBe('image');
  });

  it('test_non_string_content_type_falls_back_to_text', () => {
    // EC-3: a future writer stored a non-string — never emit it into z.string().
    expect(extractContentType({ content_type: 123 })).toBe('text');
    expect(extractContentType({ content_type: {} })).toBe('text');
    expect(extractContentType({ content_type: '' })).toBe('text'); // empty → default
  });
});
