/** The links of a wiki after a page is renamed or moved (#356). */
import { describe, expect, it } from 'vitest';

import { createWikiRelinker, sentenceAround } from './wiki-rename.js';
import { parseWikilinks } from './wikilink-parser.js';

/** `texts` has the pages by the names they have now. Gives the texts that change. */
function rename(texts: Record<string, string>, from: string, to: string): Record<string, string> {
  const pages = Object.entries(texts).map(([name, text]) => ({ id: name, name, links: parseWikilinks(text) }));
  const relinker = createWikiRelinker(pages, { pageId: to, from });
  const changed = Object.entries(texts)
    .map(([name, text]) => [name, relinker.relink(name, text)] as const)
    .filter(([name, text]) => text !== texts[name]);
  expect([...relinker.pageIds].sort()).toEqual(changed.map(([name]) => name).sort());
  return Object.fromEntries(changed);
}

describe('a renamed page', () => {
  it.each([
    ['[[B]]', '[[C]]'],
    ['[[b|the rules]]', '[[C|the rules]]'],
    ['[[B#Dates|when]]', '[[C#Dates|when]]'],
    ['[[B.md]]', '[[C.md]]'],
    ['[rules](B.md)', '[rules](C.md)'],
    ['[rules](./B.md#dates "Rules")', '[rules](C.md#dates "Rules")'],
    ['[rules](/B.md)', '[rules](/C.md)'],
    ['See [[B]], [[D]] and [b](B.md).', 'See [[C]], [[D]] and [b](C.md).'],
  ])('%s becomes %s', (before, after) => {
    expect(rename({ 'A.md': before, 'C.md': '', 'D.md': '' }, 'B.md', 'C.md')).toEqual({ 'A.md': after });
  });

  it.each([
    ['in code', '`[[B]]` and\n```\n[[B]]\n```'],
    ['to another page', '[[D]] [d](D.md)'],
    ['to a page that nobody wrote', '[[Later]]'],
    ['outside the wiki', '[b](https://example.com/B.md) ![b](B.md)'],
  ])('leaves a link %s', (_, text) => {
    expect(rename({ 'A.md': text, 'C.md': '', 'D.md': '' }, 'B.md', 'C.md')).toEqual({});
  });

  it('is written with its folder when the name alone leads to another page', () => {
    expect(rename({ 'A.md': '[[B]]', 'hr/Plan.md': '', 'sales/Plan.md': '' }, 'sales/B.md', 'sales/Plan.md')).toEqual({ 'A.md': '[[sales/Plan]]' });
  });

  it('writes what a path cannot have', () => {
    expect(rename({ 'A.md': '[b](B.md)', 'Sick leave (new).md': '' }, 'B.md', 'Sick leave (new).md')).toEqual({ 'A.md': '[b](Sick%20leave%20%28new%29.md)' });
  });

  it('gives back the links that a new name took from another page', () => {
    expect(rename({ 'A.md': '[[Plan]]', 'z/Plan.md': '', 'a/Plan.md': '' }, 'a/Draft.md', 'a/Plan.md')).toEqual({});
    expect(rename({ 'A.md': '[[Plan]]', 'a/Plan.md': '', 'z/Plan.md': '' }, 'a/Draft.md', 'a/Plan.md')).toEqual({ 'A.md': '[[z/Plan]]' });
  });
});

describe('a page that moves to another folder', () => {
  it('keeps its own links, and the ones by its name alone need no change', () => {
    const texts = {
      'start.md': '[[holidays]] [h](policies/holidays.md)',
      'hr/holidays.md': '[t](travel.md) [s](../support/hours.md) [[Travel]]',
      'policies/travel.md': '[h](holidays.md)',
      'support/hours.md': '',
    };
    expect(rename(texts, 'policies/holidays.md', 'hr/holidays.md')).toEqual({
      'start.md': '[[holidays]] [h](hr/holidays.md)',
      'hr/holidays.md': '[t](../policies/travel.md) [s](../support/hours.md) [[Travel]]',
      'policies/travel.md': '[h](../hr/holidays.md)',
    });
  });
});

describe('the sentence around a link', () => {
  const around = (text: string, link: string): string => sentenceAround(text, text.indexOf(link), text.indexOf(link) + link.length);
  it('is the one that has it, without the mark of its line', () => {
    const text = '# Trips\n\nBook early. Ask as [[Travel]] says, always. Keep the receipts.\n- See [[Hours]]\nEnd';
    expect(around(text, '[[Travel]]')).toBe('Ask as [[Travel]] says, always.');
    expect(around(text, '[[Hours]]')).toBe('See [[Hours]]');
    expect(around('[[B]]', '[[B]]')).toBe('[[B]]');
  });
  it('is cut when it is long', () => {
    const context = around(`${'word '.repeat(500)}[[B]]${' word'.repeat(500)}`, '[[B]]');
    expect(context).toMatch(/^\.\.\..*\[\[B\]\].*\.\.\.$/);
    expect(context.length).toBeLessThan(320);
  });
});
