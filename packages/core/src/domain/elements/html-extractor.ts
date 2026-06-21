/**
 * Native HTML → `Element[]` extractor (r4-api-elements T1.2, ADR D2).
 *
 * Parses content to hast via `rehype-parse` (fragment mode) and walks the tree,
 * emitting an element for each structural tag (h1-h6→title, pre>code/code→code,
 * table→table, img→figure, p→text). `char_index` locations come from hast
 * `position.offset`; for `text` the location spans the element's text content so
 * `content.slice(start,end) === text` holds. EC-3: nodes without position are
 * skipped, never throw. EC-5: cell/inline markup renders to plain text.
 */
import type { Element, Nodes } from 'hast';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';

import { makeId } from '../../contract/_shared/index.js';
import type { Element as DocElement, ElementLocation } from '../../contract/element/index.js';

import type { ElementExtractor, ElementExtractorInput } from './extractor.js';

const SKIPPED = new Set(['script', 'style', 'noscript', 'template']);
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

type HNode = Nodes;

function getText(node: HNode): string {
  if (node.type === 'text') return node.value;
  if (node.type === 'element') {
    const el = node;
    if (SKIPPED.has(el.tagName)) return '';
    return el.children.map((c) => getText(c as HNode)).join('');
  }
  return '';
}

/** offset span of a node's source (whole node, incl. tags), or null (EC-3). */
export function nodeSpan(node: HNode): ElementLocation | null {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start == null || end == null) return null;
  return { kind: 'char_index', start, end };
}

/** offset span covering only the text descendants (so slice === text). */
function textSpan(node: HNode): ElementLocation | null {
  let start: number | undefined;
  let end: number | undefined;
  const visit = (n: HNode): void => {
    if (n.type === 'text') {
      const s = n.position?.start?.offset;
      const e = n.position?.end?.offset;
      if (s != null && (start === undefined || s < start)) start = s;
      if (e != null && (end === undefined || e > end)) end = e;
    } else if (n.type === 'element') {
      const el = n;
      if (!SKIPPED.has(el.tagName)) el.children.forEach((c) => visit(c));
    }
  };
  visit(node);
  if (start == null || end == null) return null;
  return { kind: 'char_index', start, end };
}

function codeLanguage(node: Element): string | null {
  const classes = node.properties?.['className'];
  const list = Array.isArray(classes) ? classes.map(String) : [];
  const lang = list.find((c) => c.startsWith('language-'));
  return lang ? lang.slice('language-'.length) : null;
}

function tableRows(node: Element): string[][] {
  const rows: string[][] = [];
  const visit = (n: HNode): void => {
    if (n.type !== 'element') return;
    const el = n;
    if (el.tagName === 'tr') {
      rows.push(
        el.children
          .filter((c): c is Element => c.type === 'element' && (c.tagName === 'td' || c.tagName === 'th'))
          .map((cell) => getText(cell).trim()),
      );
      return;
    }
    el.children.forEach((c) => visit(c));
  };
  visit(node);
  return rows;
}

export class HtmlElementExtractor implements ElementExtractor {
  // eslint-disable-next-line @typescript-eslint/require-await -- ElementExtractor contract returns Promise (PDF impl is genuinely async); rehype parse is sync.
  async extract(input: ElementExtractorInput): Promise<DocElement[]> {
    const content =
      typeof input.content === 'string' ? input.content : Buffer.from(input.content).toString('utf-8');
    if (content.length === 0) return [];
    const root = unified().use(rehypeParse, { fragment: true }).parse(content);

    const out: DocElement[] = [];
    let index = 0;
    const base = (location: ElementLocation) => ({
      id: makeId('elt'),
      document_id: input.documentId,
      index: index++,
      location,
      created_at: new Date().toISOString(),
    });

    const walk = (node: HNode): void => {
      if (node.type !== 'element') return;
      const el = node;
      if (SKIPPED.has(el.tagName)) return;

      if (HEADINGS.has(el.tagName)) {
        const loc = nodeSpan(el);
        if (loc) out.push({ ...base(loc), kind: 'title', text: getText(el).trim(), level: Number.parseInt(el.tagName.slice(1), 10) });
        return;
      }
      if (el.tagName === 'pre' || el.tagName === 'code') {
        const codeEl = el.tagName === 'code' ? el : (el.children.find((c) => c.type === 'element' && (c).tagName === 'code') as Element | undefined);
        const loc = nodeSpan(el);
        if (codeEl && loc) {
          out.push({ ...base(loc), kind: 'code', text: getText(codeEl), language: codeLanguage(codeEl) });
          return;
        }
      }
      if (el.tagName === 'table') {
        const loc = nodeSpan(el);
        if (loc) out.push({ ...base(loc), kind: 'table', rows: tableRows(el), has_header: false });
        return;
      }
      if (el.tagName === 'img') {
        const loc = nodeSpan(el);
        const alt = el.properties?.['alt'];
        if (loc) out.push({ ...base(loc), kind: 'figure', caption: typeof alt === 'string' && alt !== '' ? alt : null });
        return;
      }
      if (el.tagName === 'p') {
        const loc = textSpan(el);
        const text = getText(el).trim();
        if (loc && text !== '') out.push({ ...base(loc), kind: 'text', text });
        return;
      }
      el.children.forEach((c) => walk(c));
    };

    root.children.forEach((c) => walk(c));
    return out;
  }
}
