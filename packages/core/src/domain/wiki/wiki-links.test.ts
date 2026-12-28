import { describe, expect, it } from 'vitest';

import { resolveWikiLinks } from './wiki-links.js';
import { parseWikilinks } from './wikilink-parser.js';

/** Pages whose id is their name, and the links and missing targets as `from > to`. */
function resolved(pages: Record<string, string>) {
  const { links, missing } = resolveWikiLinks(
    Object.entries(pages).map(([name, content]) => ({ id: name, name, links: parseWikilinks(content) })),
  );
  return {
    links: links.map((l) => `${l.from} > ${l.to}`),
    missing: missing.map((m) => `${m.from} > ${m.target}`),
  };
}

describe('resolveWikiLinks', () => {
  it('reads a relative link from the folder of the page that has it', () => {
    const pages = {
      'policies/holidays.md': '[Travel](travel.md), [Travel again](./travel.md), [Support](../support/hours.md)',
      'policies/travel.md': '',
      'support/hours.md': '',
    };
    expect(resolved(pages)).toEqual({
      links: ['policies/holidays.md > policies/travel.md', 'policies/holidays.md > support/hours.md'],
      missing: [],
    });
  });

  it('reads a path from the root when the folder of the page does not have it', () => {
    const pages = {
      'policies/holidays.md': '[Hours](/support/hours.md) [Welcome](welcome.md)',
      'support/hours.md': '[Holidays](policies/holidays.md)',
      'welcome.md': '',
    };
    expect(resolved(pages)).toEqual({
      links: [
        'policies/holidays.md > support/hours.md',
        'policies/holidays.md > welcome.md',
        'support/hours.md > policies/holidays.md',
      ],
      missing: [],
    });
  });

  it('prefers the page beside the one that links to it', () => {
    const pages = { 'a/start.md': '[[notes]] [Notes](notes.md)', 'a/notes.md': '', 'notes.md': '', 'b/notes.md': '' };
    expect(resolved(pages).links).toEqual(['a/start.md > a/notes.md']);
  });

  it('finds a page by its name in another folder', () => {
    const pages = { 'start.md': '[[Café Menu]] [[support/hours|when we open]]', 'food/cafe menu.md': '', 'support/hours.md': '' };
    expect(resolved(pages).links).toEqual(['start.md > food/cafe menu.md', 'start.md > support/hours.md']);
  });

  it('reads the slug that the wiki agent writes in its log', () => {
    expect(resolved({ 'log.md': '* Created [[orders-table]]', 'Orders Table': '' }).links).toEqual(['log.md > Orders Table']);
  });

  it('reads the encoded name and drops the anchor', () => {
    expect(resolved({ 'start.md': '[x](My%20page.md#top) [y](100%.md)', 'My page.md': '' })).toEqual({
      links: ['start.md > My page.md'],
      missing: ['start.md > 100'],
    });
  });

  it('says once, from the root, which page a link does not find', () => {
    const pages = { 'policies/holidays.md': '[a](gone.md) [b](./gone.md) [[nowhere]]', 'other/gone.md': '' };
    expect(resolved(pages)).toEqual({
      links: [],
      missing: ['policies/holidays.md > nowhere', 'policies/holidays.md > policies-gone'],
    });
  });

  it('does not count a page that links to itself', () => {
    expect(resolved({ 'a.md': '[[a]] [me](a.md)' })).toEqual({ links: [], missing: [] });
  });
});
