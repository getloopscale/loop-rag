import { describe, expect, it } from 'vitest';

import { TextElementExtractor } from './text-extractor.js';

const extractor = new TextElementExtractor();

async function extract(content: string) {
  return extractor.extract({ content, documentId: 'doc_txt', format: 'text' });
}

function assertRoundTrip(content: string, el: { kind: string; text?: string; location: { kind: string; start?: number; end?: number } }) {
  if (el.location.kind === 'char_index' && el.kind === 'text') {
    expect(content.slice(el.location.start, el.location.end)).toBe(el.text);
  } else {
    throw new Error('expected text element with char_index');
  }
}

describe('TextElementExtractor (T2.1)', () => {
  it('test_text_two_paragraphs_becomes_two_text_elements', async () => {
    const content = 'first para\n\nsecond para';
    const els = await extract(content);
    expect(els).toHaveLength(2);
    expect(els.every((e) => e.kind === 'text')).toBe(true);
    assertRoundTrip(content, els[0]!);
    assertRoundTrip(content, els[1]!);
    expect(els.map((e) => e.index)).toEqual([0, 1]);
  });

  it('test_text_single_paragraph_one_element', async () => {
    const content = 'just one paragraph here';
    const els = await extract(content);
    expect(els).toHaveLength(1);
    assertRoundTrip(content, els[0]!);
  });

  it('test_text_empty_input_yields_no_elements', async () => {
    expect(await extract('')).toEqual([]);
    expect(await extract('   \n\n  ')).toEqual([]);
  });

  it('test_text_offsets_round_trip_with_unicode', async () => {
    // EC-6
    const content = 'café 日本語\n\n✅ second';
    const els = await extract(content);
    expect(els).toHaveLength(2);
    assertRoundTrip(content, els[0]!);
    assertRoundTrip(content, els[1]!);
  });
});
