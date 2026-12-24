import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes, type TreeAdapter } from 'parse5';

import type { LoadOptions, LoadedChunk, Loader } from './types.js';
import { LoaderError } from './types.js';

const NO_TEXT = new Set(['head', 'script', 'style', 'noscript', 'template', 'svg', 'iframe']);
const AROUND_THE_TEXT = new Set(['nav', 'header', 'footer', 'aside', 'button', 'select']);
/** Elements that start on a line of their own. Any other element is part of the line it is in. */
const BLOCKS = new Set(
  ('address article aside body caption center details dialog div dl fieldset figcaption figure footer form header ' +
    'hr html legend main nav p section summary table tbody td tfoot th thead tr').split(' '),
);
const LINES = new Set(['br', 'dd', 'dt', 'li', 'option']);

/** Deeper than this the structure means nothing to a reader, and following it could exhaust the stack. */
const MAX_DEPTH = 300;
const MAX_COLUMNS = 100;
/** How much text the cells that span rows may repeat, so that a small file cannot become a huge one. */
const MAX_REPEATED = 1_000_000;

/**
 * How much the conversion may do for each character of the HTML. A page of a site spends a fraction of
 * it. Quotations inside quotations, or a table with one wide row, can ask for hundreds of times more.
 */
const WORK_PER_CHARACTER = 8;
const MIN_WORK = 10_000_000;

class TooMuchWork extends Error {}

/** Counts the elements looked at and the characters written, at every level that writes them again. */
class Budget {
  constructor(private left: number) {}

  spend(amount: number): void {
    this.left -= amount;
    if (this.left < 0) throw new TooMuchWork();
  }
}

type Nodes = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

/** A page of 10 MB has some hundreds of thousands. Each one takes memory, whatever its text. */
const MAX_NODES = 1_000_000;
/** The parser looks through the open elements at each tag. Browsers stop at 512. */
const MAX_OPEN = 5_000;

/**
 * The tree of the HTML. It uses `parse5` with no wrapper, because the wrappers also keep the position
 * of each node in the file, and finding it took minutes in a file with many lines.
 */
function parseHtml(html: string): Nodes {
  let nodes = 0;
  let open = 0;
  const refuseIf = (tooMany: boolean): void => {
    if (tooMany) throw new LoaderError('The HTML has too many elements', undefined, { length: html.length });
  };
  const treeAdapter: TreeAdapter<DefaultTreeAdapterTypes.DefaultTreeAdapterMap> = {
    ...defaultTreeAdapter,
    createElement: (...args) => {
      refuseIf((nodes += 1) > MAX_NODES);
      return defaultTreeAdapter.createElement(...args);
    },
    onItemPush: () => refuseIf((open += 1) > MAX_OPEN),
    onItemPop: () => void (open -= 1),
  };
  return parse(html, { treeAdapter, scriptingEnabled: false });
}

interface Context {
  readonly budget: Budget;
  readonly depth: number;
  /** Leaves out what is around the subject of a web page. */
  readonly page: boolean;
  /** The page says which part is the main one, and only that part is read. */
  readonly main: boolean;
  readonly inItem: boolean;
}

/** Joins the spaces of a text as a browser does, and keeps the blocks apart. */
class Writer {
  /** How many pieces were written. */
  size = 0;
  private readonly parts: string[] = [];
  private lineBreaks = 0;
  private space = false;

  constructor(private readonly budget: Budget) {}

  text(value: string): void {
    const words = value.replace(/\s+/g, ' ');
    if (words.startsWith(' ')) this.space = true;
    const body = words.trim();
    if (body === '') return;
    this.put(body);
    this.space = words.endsWith(' ');
  }

  /** Text that keeps its own spaces and lines, apart from what is around it. */
  block(value: string, lineBreaks = 2): void {
    this.break(lineBreaks);
    this.put(value);
    this.break(lineBreaks);
  }

  break(count: number): void {
    this.lineBreaks = Math.max(this.lineBreaks, count);
    this.space = false;
  }

  toString(): string {
    return this.parts.join('');
  }

  private put(value: string): void {
    this.budget.spend(value.length + 1);
    if (this.size > 0) {
      if (this.lineBreaks > 0) this.parts.push('\n'.repeat(this.lineBreaks));
      else if (this.space) this.parts.push(' ');
    }
    this.lineBreaks = 0;
    this.space = false;
    this.parts.push(value);
    this.size += 1;
  }
}

const childrenOf = (node: Nodes): readonly Nodes[] => ('childNodes' in node ? node.childNodes : []);
const isAnyElement = (node: Nodes): node is Element => 'tagName' in node;
const isElement = (node: Nodes, ...names: string[]): node is Element => isAnyElement(node) && names.includes(node.tagName);
const isText = (node: Nodes): node is DefaultTreeAdapterTypes.TextNode => node.nodeName === '#text';
const attribute = (el: Element, name: string): string | undefined => el.attrs.find((a) => a.name === name)?.value;

/** The first element that passes, no deeper than what is read as structure. */
function find(node: Nodes, test: (el: Element) => boolean, budget?: Budget, depth = 0): Element | undefined {
  if (depth > MAX_DEPTH) return undefined;
  for (const child of childrenOf(node)) {
    budget?.spend(1);
    if (!isAnyElement(child)) continue;
    const found = test(child) ? child : find(child, test, budget, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** All the text under a node. It has no recursion, so it also reads a tree that is too deep. */
function flatText(node: Nodes, separator: string): string {
  const out: string[] = [];
  const stack: Nodes[] = [node];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (isText(next)) out.push(next.value);
    if (isElement(next, 'br')) out.push('\n');
    if (isAnyElement(next) && NO_TEXT.has(next.tagName)) continue;
    for (const child of [...childrenOf(next)].reverse()) stack.push(child);
  }
  return out.join(separator);
}

/** Sets a text of several lines under a mark, such as `- ` or `> `. */
const under = (text: string, first: string, rest: string): string =>
  text.split('\n').map((line, i) => (i === 0 ? first + line : `${rest}${line}`.trimEnd())).join('\n');

function isLeftOut(el: Element, { page, main, budget }: Context): boolean {
  if (NO_TEXT.has(el.tagName)) return true;
  if (!page) return false;
  // A section `until-found` is closed, and the search of the browser opens it.
  if ((attribute(el, 'hidden') ?? 'until-found').toLowerCase() !== 'until-found') return true;
  if (!AROUND_THE_TEXT.has(el.tagName) && attribute(el, 'role') !== 'navigation') return false;
  // Inside the main part, a header or an aside is content.
  if (main && (el.tagName === 'header' || el.tagName === 'aside')) return false;
  return find(el, (inner) => inner.tagName === 'h1', budget) === undefined;
}

function render(node: Nodes, context: Context): string {
  const writer = new Writer(context.budget);
  writeChildren(node, writer, context);
  return writer.toString();
}

function writeChildren(node: Nodes, writer: Writer, context: Context): void {
  const inner = { ...context, depth: context.depth + 1 };
  for (const child of childrenOf(node)) write(child, writer, inner);
}

function writeList(list: Element, writer: Writer, context: Context): void {
  const start = Number(attribute(list, 'start') ?? 1);
  let number = list.tagName === 'ol' && Number.isInteger(start) ? start : undefined;
  writer.break(context.inItem ? 1 : 2);
  for (const child of list.childNodes) {
    // A list straight inside another one belongs to the item before it.
    const isList = isElement(child, 'ul', 'ol');
    const item = new Writer(context.budget);
    const inside = { ...context, depth: context.depth + 1, inItem: true };
    if (isElement(child, 'li')) writeChildren(child, item, inside);
    else write(child, item, inside);
    const text = item.toString();
    if (text === '') continue;
    const mark = isList ? '  ' : number === undefined ? '- ' : `${number++}. `;
    writer.block(under(text, mark, ' '.repeat(mark.length)), 1);
  }
  writer.break(context.inItem ? 1 : 2);
}

/** The rows of a table, and not those of a table inside it. */
function rowsOf(table: Element): Element[][] {
  const sections = table.childNodes.flatMap((c) => (isElement(c, 'thead', 'tbody', 'tfoot') ? c.childNodes : [c]));
  return sections
    .filter((row): row is Element => isElement(row, 'tr'))
    .map((row) => row.childNodes.filter((c): c is Element => isElement(c, 'td', 'th')));
}

/** A table that places things on the page, as in e-mails, and has no rows of data. */
function isLayoutTable(table: Element, rows: readonly Element[][], budget: Budget): boolean {
  const role = attribute(table, 'role');
  if (role === 'presentation' || role === 'none') return true;
  if (rows.some((row) => row.some((cell) => cell.tagName === 'th'))) return false;
  if (find(table, (el) => el.tagName === 'table', budget)) return true;
  return rows.filter((row) => row.length > 1).length < 2;
}

function span(cell: Element, name: 'colspan' | 'rowspan'): number {
  const value = Number(attribute(cell, name) ?? 1);
  return Number.isInteger(value) && value > 0 ? value : 1;
}

function writeTable(table: Element, rows: readonly Element[][], writer: Writer, context: Context): void {
  const { budget } = context;
  const caption = find(table, (el) => el.tagName === 'caption', budget);
  if (caption) write(caption, writer, context);
  // A cell that spans rows is written in each of them, so that a row makes sense on its own.
  const spanning = new Map<number, { text: string; rows: number }>();
  let repeated = 0;
  const addFromAbove = (cells: string[]): void => {
    for (let above = spanning.get(cells.length); above; above = spanning.get(cells.length)) {
      budget.spend(1);
      above.rows -= 1;
      if (above.rows === 0) spanning.delete(cells.length);
      repeated += above.text.length;
      cells.push(repeated > MAX_REPEATED ? '' : above.text);
    }
  };
  const lines = rows.map((row) => {
    const cells: string[] = [];
    for (const cell of row) {
      addFromAbove(cells);
      // Split and not matched: a pattern for the spaces around a line takes minutes on a long run of them.
      const lines = render(cell, context).split('\n').map((line) => line.trim());
      const text = lines.filter((line) => line !== '').join(' ').replaceAll('|', '\\|');
      const below = span(cell, 'rowspan') - 1;
      if (below > 0 && cells.length < MAX_COLUMNS) spanning.set(cells.length, { text, rows: below });
      cells.push(text);
      const across = Math.min(span(cell, 'colspan'), MAX_COLUMNS);
      budget.spend(across);
      for (let i = across; i > 1; i--) cells.push('');
    }
    addFromAbove(cells);
    return cells;
  });
  const [header, ...body] = lines.filter((cells) => cells.some((text) => text !== ''));
  if (header === undefined) return;
  const width = Math.min(MAX_COLUMNS, [header, ...body].reduce((most, cells) => Math.max(most, cells.length), 0));
  budget.spend((body.length + 2) * width * 3);
  const toLine = (cells: readonly string[]): string =>
    `| ${[...cells, ...Array<string>(Math.max(0, width - cells.length)).fill('')].join(' | ')} |`;
  writer.block([toLine(header), toLine(Array<string>(width).fill('---')), ...body.map(toLine)].join('\n'));
}

function writePre(pre: Element, writer: Writer): void {
  const code = flatText(pre, '').replace(/^\n+/, '').trimEnd();
  if (code === '') return;
  const classes = [pre, find(pre, (el) => el.tagName === 'code')].flatMap((el) => (el && attribute(el, 'class')?.split(/\s+/)) ?? []);
  const language = classes.find((name) => name.startsWith('language-'))?.slice('language-'.length) ?? '';
  const longestRun = (code.match(/`+/g) ?? []).reduce((most, run) => Math.max(most, run.length), 2);
  const fence = '`'.repeat(longestRun + 1);
  writer.block(`${fence}${language}\n${code}\n${fence}`);
}

function writeLink(link: Element, writer: Writer, context: Context): void {
  const before = writer.size;
  writeChildren(link, writer, context);
  const href = attribute(link, 'href');
  // The addresses in a page are mostly its own menus and would bury the text in a passage.
  if (context.page || writer.size === before || href === undefined || !/^(https?|mailto):/i.test(href)) return;
  if (flatText(link, '').trim() !== href) writer.text(` (${href})`);
}

function write(node: Nodes, writer: Writer, context: Context): void {
  if (isText(node)) writer.text(node.value);
  if (!isAnyElement(node) || isLeftOut(node, context)) return;
  if (context.depth > MAX_DEPTH) {
    writer.text(flatText(node, ' '));
    return;
  }
  switch (node.tagName) {
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const title = render(node, context).replace(/\s+/g, ' ');
      if (title !== '') writer.block(`${'#'.repeat(Number(node.tagName[1]))} ${title}`);
      return;
    }
    case 'ul':
    case 'ol':
      writeList(node, writer, context);
      return;
    case 'blockquote': {
      const quote = render(node, context);
      if (quote !== '') writer.block(under(quote, '> ', '> '));
      return;
    }
    case 'pre':
      writePre(node, writer);
      return;
    case 'code': {
      const code = flatText(node, '').trim();
      writer.text(code === '' || code.includes('`') ? code : `\`${code}\``);
      return;
    }
    case 'a':
      writeLink(node, writer, context);
      return;
    case 'img': {
      // The address of an image, or its bytes, are not text. Its description is.
      const alt = attribute(node, 'alt');
      if (alt !== undefined) writer.text(alt);
      return;
    }
    case 'table': {
      const rows = rowsOf(node);
      if (!isLayoutTable(node, rows, context.budget)) {
        writeTable(node, rows, writer, context);
        return;
      }
    }
  }
  const lineBreaks = BLOCKS.has(node.tagName) ? 2 : LINES.has(node.tagName) ? 1 : 0;
  if (lineBreaks > 0) writer.break(lineBreaks);
  writeChildren(node, writer, context);
  if (lineBreaks > 0) writer.break(lineBreaks);
}

/**
 * HTML as Markdown for search and quotation: headings, lists, tables and code keep their marks, and
 * the words stay as written, with no escapes and no emphasis.
 *
 * With `page`, the HTML is a page of a site and its menus, sidebars and footers are left out. A file
 * that someone uploaded keeps them, because there they may be part of the document.
 *
 * An HTML made to need far more work than its size keeps its words and loses its structure, so it
 * cannot stop the process or fill its memory. One with too many elements throws a `LoaderError`.
 *
 * It is written here because `rehype-remark` took five times as long on a file of 5 MB, and this runs
 * in the process that answers the API.
 */
export function htmlToMarkdown(html: string, options: { page?: boolean } = {}): string {
  const root = parseHtml(html);
  const budget = new Budget(html.length * WORK_PER_CHARACTER + MIN_WORK);
  const whole: Context = { budget, depth: 0, page: false, main: false, inItem: false };
  const main = options.page === true ? find(root, (el) => el.tagName === 'main' || attribute(el, 'role') === 'main') : undefined;
  let text = '';
  try {
    if (options.page === true) text = render(main ?? root, { ...whole, page: true, main: main !== undefined });
    text ||= render(root, whole);
  } catch (err) {
    if (!(err instanceof TooMuchWork)) throw err;
    text = flatText(main ?? root, ' ').replace(/\s+/g, ' ').trim();
  }
  if (find(root, (el) => el.tagName === 'h1')) return text;
  // An icon drawn in the page also has a `title`, so only the one of the document is read.
  const head = find(root, (el) => el.tagName === 'head');
  const title = head && find(head, (el) => el.tagName === 'title');
  const heading = title ? flatText(title, '').replace(/\s+/g, ' ').trim() : '';
  return [heading === '' ? '' : `# ${heading}`, text].filter((part) => part !== '').join('\n\n');
}

/** The addresses of the links of a page, as written and in its order. */
export function linksInHtml(html: string): string[] {
  const links: string[] = [];
  const left: Nodes[] = [parseHtml(html)];
  for (let node = left.pop(); node !== undefined; node = left.pop()) {
    const href = isElement(node, 'a') ? attribute(node, 'href') : undefined;
    if (href !== undefined && href !== '') links.push(href);
    for (const child of [...childrenOf(node)].reverse()) left.push(child);
  }
  return links;
}

/** HTML loader that keeps the structure, as one chunk of Markdown. */
export function createHtmlMarkdownLoader(): Loader<Buffer | string> {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await -- the Loader contract is async; the conversion is not.
    async *load(input: Buffer | string, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      const html = typeof input === 'string' ? input : input.toString('utf-8');
      let text: string;
      try {
        text = htmlToMarkdown(html);
      } catch (err) {
        throw new LoaderError('HTML to Markdown failed', err, { length: html.length });
      }
      if (text !== '') yield { text, meta: { sourceUri: opts?.sourceUri ?? 'memory://buffer', chunkIndex: 0 } };
    },
  };
}
