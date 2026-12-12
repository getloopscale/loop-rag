/**
 * M18 (T1.2) — adfToText unit tests. Edge cases (valid ADF shapes) + negative cases
 * (unknown node never throws, legacy string passthrough, null/undefined → '').
 */
import { describe, expect, it } from 'vitest';

import { adfToText, type AdfNode } from './adf-to-text.js';

describe('adfToText', () => {
  it('extracts a text leaf', () => {
    expect(adfToText({ type: 'text', text: 'hi' })).toBe('hi');
  });

  it('flattens a doc of paragraphs to newline-separated text', () => {
    const doc: AdfNode = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'first' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'second' }] },
      ],
    };
    expect(adfToText(doc)).toBe('first\nsecond');
  });

  it('renders a heading + bullet list items', () => {
    const doc: AdfNode = {
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'text', text: 'a' }] },
            { type: 'listItem', content: [{ type: 'text', text: 'b' }] },
          ],
        },
      ],
    };
    expect(adfToText(doc)).toBe('Title\na\nb');
  });

  it('renders blockquote and codeBlock as block nodes (trailing newline)', () => {
    const doc: AdfNode = {
      type: 'doc',
      content: [
        { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'quoted' }] }] },
        { type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1' }] },
      ],
    };
    expect(adfToText(doc)).toBe('quoted\n\nconst x = 1');
  });

  it('flattens a REAL nested list (listItem → paragraph → text) as Jira ADF actually nests', () => {
    const doc: AdfNode = {
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'step one' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'step two' }] }] },
          ],
        },
      ],
    };
    expect(adfToText(doc)).toBe('step one\n\nstep two');
  });

  it('recurses a table without throwing, keeping cell text', () => {
    const doc: AdfNode = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A1' }] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B1' }] }] },
            ] },
          ],
        },
      ],
    };
    expect(() => adfToText(doc)).not.toThrow();
    expect(adfToText(doc)).toContain('A1');
    expect(adfToText(doc)).toContain('B1');
  });

  it('maps hardBreak to a newline and mention/emoji to their attrs.text', () => {
    const doc: AdfNode = {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'ping ' },
        { type: 'mention', attrs: { text: '@alice' } },
        { type: 'hardBreak' },
        { type: 'emoji', attrs: { text: ':tada:' } },
      ],
    };
    expect(adfToText(doc)).toBe('ping @alice\n:tada:');
  });

  // NEGATIVE — an unknown node kind must degrade to its children, never throw.
  it('concatenates the children of an unknown node without throwing', () => {
    const doc: AdfNode = {
      type: 'someFutureNode',
      content: [{ type: 'text', text: 'x' }, { type: 'text', text: 'y' }],
    };
    expect(() => adfToText(doc)).not.toThrow();
    expect(adfToText(doc)).toBe('xy');
  });

  // NEGATIVE — a legacy rendered string (non-ADF) is passed through unchanged.
  it('passes a legacy string body through unchanged', () => {
    expect(adfToText('already plain text')).toBe('already plain text');
  });

  // NEGATIVE — null / undefined / empty content → empty string (fail-safe).
  it('returns empty string for null, undefined, or an empty doc', () => {
    expect(adfToText(null)).toBe('');
    expect(adfToText(undefined)).toBe('');
    expect(adfToText({ type: 'doc', content: [] })).toBe('');
    expect(adfToText({ type: 'text' })).toBe(''); // text node with no text
  });

  // #321 — a text run of spaces with no newline after it made the trailing-blank cleanup
  // backtrack quadratically: 50k spaces took 3.7 s on content from a third-party Jira/Confluence.
  it('strips trailing blanks in linear time on a long run of spaces', () => {
    const doc: AdfNode = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${' '.repeat(50_000)}x` }] }] };
    const started = performance.now();
    expect(adfToText(doc)).toBe(`${' '.repeat(50_000)}x`.trim());
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('still strips spaces and tabs before each line break', () => {
    const doc: AdfNode = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'a \t ' }, { type: 'hardBreak' }, { type: 'text', text: 'b\t' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'c  ' }] },
      ],
    };
    expect(adfToText(doc)).toBe('a\nb\nc');
  });
});
