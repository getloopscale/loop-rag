import { describe, expect, it } from 'vitest';

import type { ChunkedFragment } from '../chunkers/types.js';

import { embeddedText, originOf, sectionOf, withOutline } from './_internal/outline.js';

const passages = (...texts: string[]): ChunkedFragment[] =>
  texts.map((text, chunkIndex) => ({ text, tokenCount: 1, meta: { sourceUri: 's', chunkIndex } }));
const paths = (texts: string[], name?: string): (string[] | undefined)[] =>
  withOutline(passages(...texts), name).map((fragment) => fragment.meta.headingPath);

describe('withOutline', () => {
  it('tells of which site a later passage speaks', () => {
    expect(paths(['# Dunmarrow site guide\n\n## Arriving\n\nBadges.', 'There is room for 39 cars.'])).toEqual([
      undefined,
      ['Dunmarrow site guide', 'Arriving'],
    ]);
  });

  it('leaves a section when another one of its level or above starts', () => {
    expect(paths(['# Guide\n\n## A\n\n### A1\n\nx', 'y\n\n## B\n\nz', 'w'])).toEqual([
      undefined,
      ['Guide', 'A', 'A1'],
      ['Guide', 'B'],
    ]);
  });

  it('does not put a passage that opens with a heading in the section before it', () => {
    expect(paths(['## 2024\n\nx', '## 2025\n\ny', 'z'], 'Contracts.xlsx')).toEqual([
      ['Contracts'],
      ['Contracts'],
      ['Contracts', '2025'],
    ]);
  });

  it('takes a short first line as the title when the text has no heading', () => {
    expect(paths(['Travel limits for Santa Ledra\n\nHotel 95', 'Taxi 15'], 'costs-4.docx')).toEqual([
      undefined,
      ['Travel limits for Santa Ledra'],
    ]);
  });

  it('uses the name of the document when the text has no title', () => {
    expect(paths(['Each person has 25 days.', 'Ask your manager.'], 'People/Vacation policy.md')).toEqual([
      ['Vacation policy'],
      ['Vacation policy'],
    ]);
    expect(paths(['## Rules\n\nAsk first.', 'More.'], 'Release 1.5')).toEqual([['Release 1.5'], ['Release 1.5', 'Rules']]);
  });

  it('does not read a comment of a code block as a heading', () => {
    expect(paths(['# Setup\n\n```sh\n# install\n```\n\nx', 'y'])).toEqual([undefined, ['Setup']]);
  });

  it('keeps the path that the loader found', () => {
    const [fragment] = passages('x');
    const loaded = { ...fragment!, meta: { ...fragment!.meta, headingPath: ['From the loader'] } };
    expect(withOutline([loaded], 'name.md')).toEqual([loaded]);
  });
});

describe('the outline of a passage', () => {
  it('goes to the embedder in front of the text, and a passage without one goes alone', () => {
    expect(embeddedText('65 cars', sectionOf(['Guide', 'Parking']))).toBe('Guide > Parking\n\n65 cars');
    expect(embeddedText('65 cars', sectionOf(undefined))).toBe('65 cars');
  });

  it('is shown to the model after the document, without the same name twice', () => {
    expect(originOf('guide-5.md', ['Dunmarrow site guide', 'Parking'])).toBe('guide-5.md > Dunmarrow site guide > Parking');
    expect(originOf('Vacation policy.md', ['Vacation policy', 'Rules'])).toBe('Vacation policy > Rules');
    expect(originOf('notes.txt', undefined)).toBe('notes.txt');
  });
});
