import type { Nodes } from 'hast';
import { describe, expect, it } from 'vitest';

import { HtmlElementExtractor, nodeSpan } from './html-extractor.js';

const extractor = new HtmlElementExtractor();

async function extract(content: string) {
  return extractor.extract({ content, documentId: 'doc_html', format: 'html' });
}

describe('HtmlElementExtractor (T1.2)', () => {
  it('test_html_h2_becomes_title_level_2', async () => {
    const els = await extract('<h2>Hello</h2>');
    expect(els.find((e) => e.kind === 'title')).toMatchObject({
      kind: 'title',
      text: 'Hello',
      level: 2,
    });
  });

  it('test_html_pre_code_becomes_code_with_language', async () => {
    const els = await extract('<pre><code class="language-ts">const x = 1;</code></pre>');
    expect(els.find((e) => e.kind === 'code')).toMatchObject({
      kind: 'code',
      language: 'ts',
      text: 'const x = 1;',
    });
  });

  it('test_html_table_becomes_table_rows', async () => {
    const html = '<table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>';
    const els = await extract(html);
    expect(els.find((e) => e.kind === 'table')).toMatchObject({
      kind: 'table',
      rows: [
        ['a', 'b'],
        ['1', '2'],
      ],
    });
  });

  it('test_html_td_with_inline_markup_renders_plain_text', async () => {
    // EC-5
    const els = await extract('<table><tr><td><b>x</b></td></tr></table>');
    expect(els.find((e) => e.kind === 'table')).toMatchObject({ kind: 'table', rows: [['x']] });
  });

  it('test_html_img_becomes_figure_with_caption', async () => {
    const els = await extract('<img src="cat.png" alt="a cat">');
    expect(els.find((e) => e.kind === 'figure')).toMatchObject({ kind: 'figure', caption: 'a cat' });
  });

  it('test_html_p_becomes_text', async () => {
    const content = '<p>hello world</p>';
    const els = await extract(content);
    const el = els.find((e) => e.kind === 'text')!;
    expect(el.kind).toBe('text');
    if (el.kind === 'text' && el.location.kind === 'char_index') {
      expect(content.slice(el.location.start, el.location.end)).toBe(el.text);
    } else {
      throw new Error('expected text element with char_index');
    }
  });

  it('test_html_empty_input_yields_no_elements', async () => {
    expect(await extract('')).toEqual([]);
  });

  it('test_html_node_without_position_is_skipped', () => {
    // EC-3: a hast node lacking position.offset → nodeSpan returns null.
    const noPos = { type: 'element', tagName: 'p', children: [] } as unknown as Nodes;
    expect(nodeSpan(noPos)).toBeNull();
    const ok = { type: 'element', tagName: 'p', children: [], position: { start: { offset: 0 }, end: { offset: 7 } } } as unknown as Nodes;
    expect(nodeSpan(ok)).toEqual({ kind: 'char_index', start: 0, end: 7 });
  });
});
