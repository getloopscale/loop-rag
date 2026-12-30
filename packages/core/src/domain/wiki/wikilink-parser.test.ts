import { describe, expect, it } from 'vitest';

import { parseWikilinks, slugifyWikiName, splitHeading } from './wikilink-parser.js';

describe('slugifyWikiName', () => {
  it('normalizes a page name to a stable slug', () => {
    expect(slugifyWikiName('Getting Started')).toBe('getting-started');
    expect(slugifyWikiName('Getting Started.md')).toBe('getting-started');
    expect(slugifyWikiName('  Café Menu ')).toBe('cafe-menu');
  });
});

it('splits the heading from the page, and leaves a sign of the name', () => {
  expect(splitHeading('Plano#Regras')).toEqual({ page: 'Plano', heading: 'Regras' });
  expect(splitHeading('C#')).toEqual({ page: 'C#', heading: null });
});

const name = (target: string) => ({ kind: 'name', target });
const path = (target: string) => ({ kind: 'path', target });

describe('parseWikilinks', () => {
  it('parses [[target]] and [[target|label]] forms (target first)', () => {
    const md = 'See [[customers]] and [[Orders Table|the orders]].';
    expect(parseWikilinks(md)).toEqual([name('customers'), name('Orders Table')]);
  });
  it('parses [label](/pages/slug.md) relative markdown links', () => {
    const md = 'Read [Customers](/pages/customers.md) and [Orders](orders.md).';
    expect(parseWikilinks(md)).toEqual([path('/pages/customers.md'), path('orders.md')]);
  });
  it('ignores what is written as code', () => {
    const md = 'Type `[[page]]` like this:\n\n```md\n[[customers]]\n[x](orders.md)\n```\n\n[[after]]\n\n~~~\n[[unclosed]]';
    expect(parseWikilinks(md)).toEqual([name('after')]);
  });
  it('ignores external, mailto, anchor and image links', () => {
    const md = '[ext](https://x.com) [mail](mailto:a@b.c) [anchor](#top) ![img](/pages/logo.png)';
    expect(parseWikilinks(md)).toEqual([]);
  });
  it('dedups targets preserving first-seen order', () => {
    const md = '[[b]] [[a]] [c](c.md) [[b|again]] [c again](c.md#part)';
    expect(parseWikilinks(md)).toEqual([name('b'), name('a'), path('c.md')]);
  });
  it('returns empty for content with no links', () => {
    expect(parseWikilinks('plain text, no links here')).toEqual([]);
  });
});

// #321 — runs of brackets with no closing pair made the link patterns backtrack
// quadratically on wiki pages, which are tenant content: 50k took 3.8 s.
describe('parseWikilinks on hostile markdown', () => {
  const ceilingMs = 1_000;
  for (const [name, md] of [
    ['open wikilinks', '[['.repeat(25_000)],
    ['open labels', '[[a|'.repeat(12_500)],
    ['open markdown links', '['.repeat(50_000)],
    ['unclosed link targets', '[](a'.repeat(12_500)],
    ['unclosed code blocks', '```\n'.repeat(12_501)],
    ['fences of growing length', Array.from({ length: 300 }, (_, i) => '`'.repeat(i + 3)).join('\n')],
    ['stray backticks', '` \n'.repeat(20_000)],
  ] as const) {
    it(`returns quickly on ${name}`, () => {
      const started = performance.now();
      parseWikilinks(md);
      expect(performance.now() - started).toBeLessThan(ceilingMs);
    });
  }

  it('still finds links next to stray brackets', () => {
    expect(parseWikilinks('[[ [[customers]] and [x [Orders](orders.md)')).toEqual([name('customers'), path('orders.md')]);
  });
});
