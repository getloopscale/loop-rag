import { describe, expect, it } from 'vitest';

import { parseWikilinks, slugifyWikiName } from './wikilink-parser.js';

describe('slugifyWikiName', () => {
  it('normalizes a page name to a stable slug', () => {
    expect(slugifyWikiName('Getting Started')).toBe('getting-started');
    expect(slugifyWikiName('Getting Started.md')).toBe('getting-started');
    expect(slugifyWikiName('  Café Menu ')).toBe('cafe-menu');
  });
});

describe('parseWikilinks', () => {
  it('parses [[target]] and [[target|label]] forms (target first)', () => {
    const md = 'See [[customers]] and [[Orders Table|the orders]].';
    expect(parseWikilinks(md)).toEqual(['customers', 'orders-table']);
  });
  it('parses [label](/pages/slug.md) relative markdown links', () => {
    const md = 'Read [Customers](/pages/customers.md) and [Orders](orders.md).';
    expect(parseWikilinks(md)).toEqual(['customers', 'orders']);
  });
  it('ignores external, mailto, anchor and image links', () => {
    const md = '[ext](https://x.com) [mail](mailto:a@b.c) [anchor](#top) ![img](/pages/logo.png)';
    expect(parseWikilinks(md)).toEqual([]);
  });
  it('dedups targets preserving first-seen order', () => {
    const md = '[[a]] [[b]] [a again](/pages/a.md)';
    expect(parseWikilinks(md)).toEqual(['a', 'b']);
  });
  it('returns empty for content with no links', () => {
    expect(parseWikilinks('plain text, no links here')).toEqual([]);
  });
});
