import type { Node } from 'mdast';
import { describe, expect, it } from 'vitest';

import { charIndexOf, MarkdownElementExtractor } from './markdown-extractor.js';

const extractor = new MarkdownElementExtractor();

async function extract(content: string) {
  return extractor.extract({ content, documentId: 'doc_md', format: 'markdown' });
}

describe('MarkdownElementExtractor (T1.1)', () => {
  it('test_markdown_heading_becomes_title_with_level', async () => {
    const els = await extract('# Hello');
    expect(els).toHaveLength(1);
    const el = els[0]!;
    expect(el.kind).toBe('title');
    expect(el).toMatchObject({ kind: 'title', text: 'Hello', level: 1 });
    expect(el.document_id).toBe('doc_md');
    expect(el.location.kind).toBe('char_index');
  });

  it('test_markdown_code_fence_becomes_code_with_language', async () => {
    const els = await extract('```ts\nconst x = 1;\n```');
    expect(els).toHaveLength(1);
    expect(els[0]).toMatchObject({ kind: 'code', language: 'ts', text: 'const x = 1;' });
  });

  it('test_markdown_table_becomes_table_rows', async () => {
    const md = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    const els = await extract(md);
    const table = els.find((e) => e.kind === 'table');
    expect(table).toMatchObject({
      kind: 'table',
      rows: [
        ['a', 'b'],
        ['1', '2'],
      ],
      has_header: true,
    });
  });

  it('test_markdown_table_cell_with_bold_renders_plain_text', async () => {
    // EC-5: a cell with inline markup renders to plain text, not raw markdown/AST.
    const md = '| h |\n| --- |\n| **x** |';
    const els = await extract(md);
    const table = els.find((e) => e.kind === 'table');
    expect(table).toMatchObject({ kind: 'table', rows: [['h'], ['x']] });
  });

  it('test_markdown_image_becomes_figure_with_caption', async () => {
    const els = await extract('![a cat](cat.png)');
    expect(els).toHaveLength(1);
    expect(els[0]).toMatchObject({ kind: 'figure', caption: 'a cat' });
  });

  it('test_markdown_paragraph_becomes_text', async () => {
    const content = 'hello world';
    const els = await extract(content);
    expect(els).toHaveLength(1);
    const el = els[0]!;
    expect(el.kind).toBe('text');
    if (el.kind === 'text' && el.location.kind === 'char_index') {
      expect(content.slice(el.location.start, el.location.end)).toBe(el.text);
    } else {
      throw new Error('expected text element with char_index');
    }
  });

  it('test_markdown_offsets_round_trip_with_unicode', async () => {
    // EC-6: multi-byte content; mdast offsets are UTF-16 code units == JS slice.
    const content = 'café — 日本語 ✅ end';
    const els = await extract(content);
    const el = els[0]!;
    if (el.kind === 'text' && el.location.kind === 'char_index') {
      expect(content.slice(el.location.start, el.location.end)).toBe(el.text);
    } else {
      throw new Error('expected text element with char_index');
    }
  });

  it('test_markdown_index_is_monotonic_across_elements', async () => {
    const els = await extract('# Title\n\npara one\n\npara two');
    expect(els.map((e) => e.index)).toEqual([0, 1, 2]);
  });

  it('test_markdown_empty_input_yields_no_elements', async () => {
    expect(await extract('')).toEqual([]);
  });

  it('test_markdown_node_without_position_is_skipped', () => {
    // EC-3: a node lacking position.offset → charIndexOf returns null (the
    // extractor `continue`s past it instead of throwing on undefined offsets).
    const noPos = { type: 'paragraph' } as unknown as Node;
    expect(charIndexOf(noPos)).toBeNull();
    const partial = { type: 'paragraph', position: { start: {}, end: {} } } as unknown as Node;
    expect(charIndexOf(partial)).toBeNull();
    const ok = { type: 'paragraph', position: { start: { offset: 0 }, end: { offset: 4 } } } as unknown as Node;
    expect(charIndexOf(ok)).toEqual({ kind: 'char_index', start: 0, end: 4 });
  });
});
