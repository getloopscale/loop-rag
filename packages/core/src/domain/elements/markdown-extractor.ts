/**
 * Native markdown → `Element[]` extractor (r4-api-elements T1.1, ADR D2).
 *
 * Parses content to mdast via `remark-parse` and walks top-level nodes,
 * reading `node.position.{start,end}.offset` for `char_index` locations
 * (EC-3: nodes without a position are skipped, never throw). Kind dispatch:
 * heading→title(level), code→code(language), table→table(rows), top-level
 * image→figure(caption), everything else with text→text.
 *
 * Note (EC-7): only top-level nodes are emitted — nested structure (a heading
 * inside a blockquote) is not separately extracted (MVP, KISS).
 */
import type { Node, Root, RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

import { makeId } from '../../contract/_shared/index.js';
import type { Element, ElementLocation } from '../../contract/element/index.js';

import type { ElementExtractor, ElementExtractorInput } from './extractor.js';

/** Render the plain-text content of a node (EC-5: inline markup → text). */
function nodeToText(node: Node): string {
  if ('value' in node && typeof node.value === 'string') return node.value;
  if ('children' in node && Array.isArray(node.children)) {
    return (node.children as Node[]).map(nodeToText).join('');
  }
  return '';
}

/** char_index location from a node's source span, or null when unavailable (EC-3). */
export function charIndexOf(node: Node): ElementLocation | null {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start == null || end == null) return null;
  return { kind: 'char_index', start, end };
}

/** A top-level paragraph whose only meaningful child is an image is a figure. */
function imageInParagraph(node: RootContent): { alt: string | null } | null {
  if (node.type !== 'paragraph') return null;
  const imgs = node.children.filter((c) => c.type === 'image');
  const others = node.children.filter((c) => c.type !== 'image' && nodeToText(c).trim() !== '');
  const img = imgs[0];
  if (img !== undefined && imgs.length === 1 && others.length === 0) {
    return { alt: img.type === 'image' && img.alt ? img.alt : null };
  }
  return null;
}

/** Extract table rows as plain-text cells (EC-5); first row is the header. */
function tableRows(node: Extract<RootContent, { type: 'table' }>): string[][] {
  return node.children.map((row) => row.children.map((cell) => nodeToText(cell).trim()));
}

export class MarkdownElementExtractor implements ElementExtractor {
  // eslint-disable-next-line @typescript-eslint/require-await -- ElementExtractor contract returns Promise (PDF impl is genuinely async); mdast parse is sync.
  async extract(input: ElementExtractorInput): Promise<Element[]> {
    const content = typeof input.content === 'string' ? input.content : Buffer.from(input.content).toString('utf-8');
    if (content.length === 0) return [];
    // remark-gfm enables GFM table parsing (deterministic, no external service).
    const root: Root = unified().use(remarkParse).use(remarkGfm).parse(content);

    const out: Element[] = [];
    let index = 0;
    const base = (location: ElementLocation) => ({
      id: makeId('elt'),
      document_id: input.documentId,
      index: index++,
      location,
      created_at: new Date().toISOString(),
    });

    for (const node of root.children) {
      const location = charIndexOf(node);
      if (location === null) continue; // EC-3

      if (node.type === 'heading') {
        out.push({ ...base(location), kind: 'title', text: nodeToText(node).trim(), level: node.depth });
        continue;
      }
      if (node.type === 'code') {
        out.push({ ...base(location), kind: 'code', text: node.value, language: node.lang ?? null });
        continue;
      }
      if (node.type === 'table') {
        const rows = tableRows(node);
        out.push({ ...base(location), kind: 'table', rows, has_header: true });
        continue;
      }
      const fig = imageInParagraph(node);
      if (fig !== null) {
        out.push({ ...base(location), kind: 'figure', caption: fig.alt });
        continue;
      }
      const text = nodeToText(node).trim();
      if (text === '') continue;
      out.push({ ...base(location), kind: 'text', text });
    }
    return out;
  }
}
