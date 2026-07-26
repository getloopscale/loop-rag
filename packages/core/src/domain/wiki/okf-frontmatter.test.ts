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

  // NOT a schema guard, despite what this case used to be named (issue #128, ADR D5).
  // Measured: `!!js/function` throws `YAMLException: unknown tag` under ALL FOUR js-yaml
  // v4 schemas, because v4 moved the JS types out to the separate `js-yaml-js-types`
  // package. This case therefore passes unchanged even if the `schema:` argument is
  // deleted — it proved nothing about the schema. What it DOES measure is real and worth
  // keeping: an unknown tag is rejected fail-closed. The actual schema invariant is
  // pinned by the two mutation-proven cases below.
  it('fails closed on an unknown YAML tag', () => {
    const body = '---\ntype: !!js/function "function(){return 1}"\n---\nx';
    const r = parseOkfFrontmatter(body);
    expect(r.okf.type).toBe('concept');
  });

  it('keeps a YAML merge key literal (the safe schema has no merge type)', () => {
    // The merge is at the TOP level so its effect is observable through the public API:
    // under DEFAULT_SCHEMA `<<` splices `title` into the root map and okf.title becomes
    // 'Merged Title'; under JSON_SCHEMA `<<` stays a literal key and no splice happens.
    // This is the GHSA-52cp-r559-cp3m vector (merge-key chains) asserted as behavior.
    const body = '---\ntype: metric\nbase: &a\n  title: Merged Title\n<<: *a\n---\nBody.';
    const r = parseOkfFrontmatter(body);
    expect(r.okf.type).toBe('metric'); // the document parsed; it did not fail closed
    expect(r.okf.title).toBeUndefined(); // the merge did NOT splice
  });

  it('keeps a date-like timestamp as a string (no Date coercion)', () => {
    // Under DEFAULT_SCHEMA this scalar becomes a Date, `typeof` is 'object', and the
    // string guard in the parser then drops the field silently — a product bug (loss of
    // a real OKF field) that exists independently of the advisory.
    const body = '---\ntype: metric\ntimestamp: 2024-01-01\n---\nBody.';
    const r = parseOkfFrontmatter(body);
    expect(typeof r.okf.timestamp).toBe('string'); // states the invariant
    expect(r.okf.timestamp).toBe('2024-01-01'); // and its value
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
