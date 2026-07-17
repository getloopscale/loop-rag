import { describe, expect, it } from 'vitest';

import { parseOkfFrontmatter } from './okf-frontmatter.js';

describe('parseOkfFrontmatter', () => {
  it('parses a leading frontmatter block into okf fields + strips it from content', () => {
    const body = '---\ntype: metric\ntitle: Revenue\ntags: [revenue, finance]\n---\nThe body text.';
    const r = parseOkfFrontmatter(body);
    expect(r.okf.type).toBe('metric');
    expect(r.okf.title).toBe('Revenue');
    expect(r.okf.tags).toEqual(['revenue', 'finance']);
    expect(r.content).toBe('The body text.');
  });

  it('defaults type to concept when there is no frontmatter', () => {
    const r = parseOkfFrontmatter('Just a body, no fence.');
    expect(r.okf.type).toBe('concept');
    expect(r.okf.tags).toBeUndefined();
    expect(r.content).toBe('Just a body, no fence.');
  });

  it('fails closed to concept on malformed YAML, preserving the original body', () => {
    const body = '---\ntype: [unclosed\n---\nBody.';
    const r = parseOkfFrontmatter(body);
    expect(r.okf.type).toBe('concept');
    expect(r.content).toBe(body);
  });

  it('treats a mid-document --- as body, not frontmatter', () => {
    const body = 'Intro paragraph.\n\n---\n\nA horizontal rule section.';
    const r = parseOkfFrontmatter(body);
    expect(r.okf.type).toBe('concept');
    expect(r.content).toBe(body);
  });

  it('does NOT execute an unsafe YAML tag (js-yaml safe-load)', () => {
    const body = '---\ntype: !!js/function "function(){return 1}"\n---\nx';
    const r = parseOkfFrontmatter(body);
    expect(r.okf.type).toBe('concept');
  });

  it('rejects an oversized frontmatter block (fail-closed)', () => {
    const body = `---\nx: ${'a'.repeat(20000)}\n---\nBody.`;
    const r = parseOkfFrontmatter(body);
    expect(r.okf.type).toBe('concept');
    expect(r.content).toBe(body);
  });

  it('captures path (normalized traversal-safe) + categories', () => {
    const body = '---\ntype: metric\npath: /tables/../tables/customers.md\ncategories: [tables, finance]\n---\nBody.';
    const r = parseOkfFrontmatter(body);
    expect(r.okf.path).toBe('tables/customers.md');
    expect(r.okf.categories).toEqual(['tables', 'finance']);
  });
});
