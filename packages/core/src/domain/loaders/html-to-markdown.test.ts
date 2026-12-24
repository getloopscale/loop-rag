import { describe, expect, it } from 'vitest';

import { createHtmlMarkdownLoader, htmlToMarkdown, linksInHtml } from './html-to-markdown.js';
import { LoaderError } from './types.js';

describe('htmlToMarkdown', () => {
  it('keeps headings, lists and paragraphs apart', () => {
    const html = '<h1>Contrato</h1><p>Leia antes.</p><h2>Prazos</h2><ul><li>Prazo: 30 dias</li><li>Multa: 10%</li></ul>';
    expect(htmlToMarkdown(html)).toBe('# Contrato\n\nLeia antes.\n\n## Prazos\n\n- Prazo: 30 dias\n- Multa: 10%');
  });

  it('writes a table with its header', () => {
    const html = '<table><thead><tr><th>Plano</th><th>Preço</th></tr></thead><tbody><tr><td>Pro</td><td>R$ 90</td></tr></tbody></table>';
    expect(htmlToMarkdown(html)).toBe('| Plano | Preço |\n| --- | --- |\n| Pro | R$ 90 |');
  });

  it('writes a cell that spans rows in each of them, so no value moves to another column', () => {
    const html =
      '<table><tr><th>Plano</th><th>Mês</th><th>Preço</th></tr><tr><td rowspan="2">Pro</td><td>Jan</td><td>90</td></tr><tr><td>Fev</td><td>95</td></tr><tr><td colspan="2">Total</td><td>185</td></tr></table>';
    expect(htmlToMarkdown(html).split('\n').slice(2)).toEqual(['| Pro | Jan | 90 |', '| Pro | Fev | 95 |', '| Total |  | 185 |']);
  });

  it('keeps nested and numbered lists, quotations and code', () => {
    const html =
      '<ol start="3"><li>Um<ul><li>dentro</li></ul></li><li><p>Dois</p><p>mais</p></li></ol><blockquote><p>a</p><p>b</p></blockquote><pre><code class="language-ts">if (a) {\n  b();\n}\n</code></pre><p>Rode <code>npm i</code>.</p>';
    expect(htmlToMarkdown(html)).toBe(
      '3. Um\n   - dentro\n4. Dois\n\n   mais\n\n> a\n>\n> b\n\n```ts\nif (a) {\n  b();\n}\n```\n\nRode `npm i`.',
    );
  });

  it('joins the spaces of a line as a browser does', () => {
    expect(htmlToMarkdown('<p>\n  um <b>dois</b>,<i> três</i>\n  <span>quatro</span></p>\n<div>cinco<br>seis</div>')).toBe(
      'um dois, três quatro\n\ncinco\nseis',
    );
  });

  it('keeps the address of a link in a file, and only its text in a web page', () => {
    const html = '<p>Veja a <a href="https://example.com/regra">regra</a> e o <a href="#fim">fim</a>.</p>';
    expect(htmlToMarkdown(html)).toBe('Veja a regra (https://example.com/regra) e o fim.');
    expect(htmlToMarkdown(html, { page: true })).toBe('Veja a regra e o fim.');
  });

  it('reads the text of a page nested deeper than any reader needs', () => {
    expect(htmlToMarkdown(`${'<div>'.repeat(1500)}fundo`)).toBe('fundo');
    expect(htmlToMarkdown(`${'<table><tr><td>'.repeat(300)}fundo`)).toBe('fundo');
    expect(htmlToMarkdown(`${'<ul><li>'.repeat(500)}fundo`)).toContain('fundo');
  });

  it('does not let cells that span rows make a small file huge', () => {
    const cells = `<td rowspan="60000">${'x'.repeat(1000)}</td>`.repeat(20);
    const html = `<table><tr>${cells}</tr>${'<tr><td>a</td></tr>'.repeat(5000)}</table>`;
    expect(htmlToMarkdown(html).length).toBeLessThan(3_000_000);
  });

  // Each of these repeats text or work at every level or cell. The words are kept, without the structure.
  it.each([
    ['quotations', '<blockquote>'.repeat(290) + '<p>word</p>'.repeat(3_000)],
    ['lists', '<ul><li>'.repeat(145) + '<p>word</p>'.repeat(10_000)],
    ['cells that span columns', `<table><tr><th>word</th></tr>${'<tr><td colspan=100>v</td></tr>'.repeat(80_000)}</table>`],
    ['short rows under a wide one', `<table><tr>${'<th>word</th>'.repeat(100)}</tr>${'<tr><td>v'.repeat(60_000)}</table>`],
  ])('does not let %s make a small file huge', (_name, html) => {
    const text = htmlToMarkdown(html);
    expect(text.length).toBeLessThan(html.length);
    expect(text).toContain('word');
  });

  it('keeps the quotation marks of a long thread of e-mail', () => {
    const reply = '<p>Some words that a person wrote in this reply.</p>'.repeat(100);
    const html = `<blockquote>${reply}`.repeat(30);
    expect(htmlToMarkdown(html).split('\n').at(-1)).toMatch(/^(> ){30}Some words/);
  });

  it('keeps a closed section that the search of the browser can open', () => {
    const html = '<p hidden>never shown</p><p hidden="until-found">closed</p><p>open</p>';
    expect(htmlToMarkdown(html, { page: true })).toBe('closed\n\nopen');
  });

  it('lists the addresses of the links in the order of the page', () => {
    const html = '<a href="/one">1</a><div><p><a href="two?a=1&amp;b=2"><b>2</b></a></p></div><a>none</a><a href="">empty</a><a href="/three">3</a>';
    expect(linksInHtml(html)).toEqual(['/one', 'two?a=1&b=2', '/three']);
  });

  it('lists the links of a page with many lines in little time', () => {
    const start = performance.now();
    expect(linksInHtml(`${'<p>word</p>\n'.repeat(100_000)}<a href="/next">next</a>`)).toEqual(['/next']);
    expect(performance.now() - start).toBeLessThan(3_000);
  });

  it('reads many lines in little time', () => {
    const start = performance.now();
    expect(htmlToMarkdown(`<pre>a${'\n'.repeat(1_000_000)}b</pre>`)).toContain('b');
    expect(htmlToMarkdown('<p>word</p>\n'.repeat(100_000))).toContain('word');
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it.each([
    ['elements', '<b><i><p>'.repeat(200_000)],
    ['open elements', '<div>'.repeat(20_000)],
  ])('refuses a file with too many %s before it fills the memory', (_name, html) => {
    expect(() => htmlToMarkdown(html)).toThrow(LoaderError);
  });

  it('is not stopped by a cell with a long run of spaces', () => {
    const html = `<table><tr><th>a</th></tr><tr><td><pre>x${' '.repeat(200_000)}y</pre></td></tr></table>`;
    const start = performance.now();
    expect(htmlToMarkdown(html)).toContain('y');
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('reads a table that only places things on the page as text', () => {
    const html =
      '<table><tr><td><table role="presentation"><tr><td><p>Olá, Ana.</p><p>Seu pedido saiu.</p></td></tr></table></td></tr></table>';
    expect(htmlToMarkdown(html)).toBe('Olá, Ana.\n\nSeu pedido saiu.');
  });

  it('keeps the words as they are written, so a search finds them', () => {
    expect(htmlToMarkdown('<p>Use snake_case, 2*3 e [x] em a|b.</p>')).toBe('Use snake_case, 2*3 e [x] em a|b.');
  });

  it('keeps a bar inside a cell from starting another column', () => {
    const html = '<table><tr><th>Op</th><th>Uso</th></tr><tr><td>a|b</td><td>ou</td></tr></table>';
    expect(htmlToMarkdown(html)).toContain('a\\|b');
  });

  it('leaves out scripts, styles and images written inside the page', () => {
    const html =
      '<head><style>.a{color:red}</style></head><script>alert(1)</script><noscript>ligue o js</noscript><p>Texto</p><img alt="Mapa" src="data:image/png;base64,AAAA">';
    expect(htmlToMarkdown(html)).toBe('Texto\n\nMapa');
  });

  it('starts with the title of the document when no heading says it', () => {
    const head = '<head><title> Férias\n 2026 </title></head>';
    expect(htmlToMarkdown(`${head}<p>30 dias.</p>`)).toBe('# Férias 2026\n\n30 dias.');
    expect(htmlToMarkdown(`${head}<h1>Política</h1><p>30 dias.</p>`)).toBe('# Política\n\n30 dias.');
    expect(htmlToMarkdown('<svg><title>Ícone</title></svg><p>30 dias.</p>')).toBe('30 dias.');
    expect(htmlToMarkdown(`${head}<main><p>30 dias.</p></main>`, { page: true })).toBe('# Férias 2026\n\n30 dias.');
  });

  it('keeps the footer of a file, which may be part of the document', () => {
    expect(htmlToMarkdown('<p>Corpo</p><footer>Vigência: 2026</footer>')).toBe('Corpo\n\nVigência: 2026');
  });

  describe('of a web page', () => {
    const page = (html: string) => htmlToMarkdown(html, { page: true });

    it('leaves out menus, sidebars and footers', () => {
      const html =
        '<header><a href="/">Início</a></header><nav>Menu</nav><aside>Anúncio</aside><h1>Férias</h1><p>30 dias.</p><footer>© 2026</footer>';
      expect(page(html)).toBe('# Férias\n\n30 dias.');
    });

    it('reads only the main part when the page says which it is', () => {
      const html = '<div class="menu">Menu</div><main><nav>Trilha</nav><h1>Férias</h1><aside>Nota: vale para todos.</aside></main><div>Rodapé</div>';
      expect(page(html)).toBe('# Férias\n\nNota: vale para todos.');
    });

    it('keeps the title when it is in the header', () => {
      expect(page('<header><h1>Férias</h1></header><p>30 dias.</p>')).toBe('# Férias\n\n30 dias.');
    });

    it('keeps the text of a page that is only what would be left out', () => {
      expect(page('<nav>Tudo aqui</nav>')).toBe('Tudo aqui');
    });
  });
});

describe('createHtmlMarkdownLoader', () => {
  it('gives one chunk, and none for a file with no text', async () => {
    const read = async (html: string) => {
      const chunks = [];
      for await (const c of createHtmlMarkdownLoader().load(Buffer.from(html))) chunks.push(c);
      return chunks;
    };
    expect(await read('<h1>Um</h1><p>dois</p>')).toEqual([
      { text: '# Um\n\ndois', meta: { sourceUri: 'memory://buffer', chunkIndex: 0 } },
    ]);
    expect(await read('<script>x</script>')).toEqual([]);
  });
});
