/**
 * Native plain-text → `Element[]` extractor (r4-api-elements T2.1, ADR D2).
 *
 * Splits content into paragraphs on blank lines and emits one `text` element
 * per paragraph with a `char_index` location whose span equals the paragraph
 * text (so `content.slice(start,end) === text`). Whitespace-only input yields
 * no elements.
 */
import { makeId } from '../../contract/_shared/index.js';
import type { Element } from '../../contract/element/index.js';

import type { ElementExtractor, ElementExtractorInput } from './extractor.js';

const PARAGRAPH_SPLIT = /\n[ \t]*\n/;

export class TextElementExtractor implements ElementExtractor {
  // eslint-disable-next-line @typescript-eslint/require-await -- ElementExtractor contract returns Promise (PDF impl is genuinely async); text split is sync.
  async extract(input: ElementExtractorInput): Promise<Element[]> {
    const content =
      typeof input.content === 'string' ? input.content : Buffer.from(input.content).toString('utf-8');
    if (content.trim().length === 0) return [];

    const out: Element[] = [];
    let cursor = 0;
    let index = 0;
    for (const segment of content.split(PARAGRAPH_SPLIT)) {
      const start = cursor;
      cursor += segment.length;
      // advance the cursor past the delimiter that split() consumed (recompute
      // exact delimiter length from the original content to keep offsets honest).
      const delim = content.slice(cursor).match(/^\n[ \t]*\n/);
      cursor += delim ? delim[0].length : 0;

      const trimmed = segment.trim();
      if (trimmed === '') continue;
      // tighten the span to the trimmed text so slice(start,end) === text
      const leading = segment.length - segment.trimStart().length;
      const elStart = start + leading;
      const elEnd = elStart + trimmed.length;
      out.push({
        id: makeId('elt'),
        document_id: input.documentId,
        index: index++,
        location: { kind: 'char_index', start: elStart, end: elEnd },
        created_at: new Date().toISOString(),
        kind: 'text',
        text: trimmed,
      });
    }
    return out;
  }
}
