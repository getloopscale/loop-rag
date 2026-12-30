/**
 * Where each passage stands in the text that the document stores, so that a citation can open it (#363).
 *
 * The chunkers cut a text and keep the order, but not the places. A passage is looked for after the one
 * before it. When only the space between its lines differs, as where two pages meet, the passage takes the
 * text that is stored. One that is not there gets no place, and never one that is close.
 */
import type { ChunkedFragment } from '../../chunkers/types.js';

/** The offset where a part of the text starts, and its page. Null when the page is not known. */
export type PageStart = readonly [offset: number, page: number | null];

export interface StoredText {
  readonly text: string;
  readonly version: number;
  readonly pages?: readonly PageStart[];
}

/** Space that the chunker may have left out between two passages. */
const SLACK = 1_000;

function find(text: string, passage: string, from: number, until: number): { start: number; end: number } | undefined {
  const window = text.slice(from, until);
  const exact = window.indexOf(passage);
  if (exact !== -1) return { start: from + exact, end: from + exact + passage.length };
  const loose = passage.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)).join(String.raw`\s+`);
  const match = passage.trim() === '' ? null : new RegExp(loose).exec(window);
  return match === null ? undefined : { start: from + match.index, end: from + match.index + match[0].length };
}

function pageAt(pages: readonly PageStart[], offset: number): number | null {
  let page: number | null = null;
  for (const [start, number] of pages) {
    if (start > offset) break;
    page = number;
  }
  return page;
}

export function placePassages(fragments: readonly ChunkedFragment[], { text, version, pages = [] }: StoredText): ChunkedFragment[] {
  let from = 0;
  /** The end of what was read so far, with the length of the passages that were not found. */
  let read = 0;
  return fragments.map((fragment) => {
    const meta = { ...fragment.meta };
    // The chunker gives every passage the page where the text starts.
    delete meta.pageNumber;
    const found = find(text, fragment.text, from, read + fragment.text.length * 2 + SLACK);
    if (found === undefined) {
      read += fragment.text.length;
      return { ...fragment, meta };
    }
    from = found.start + 1;
    read = Math.max(read, found.end);
    const passage = text.slice(found.start, found.end);
    const first = pageAt(pages, found.start + (passage.length - passage.trimStart().length));
    const last = pageAt(pages, found.start + Math.max(0, passage.trimEnd().length - 1));
    return {
      ...fragment,
      text: passage,
      meta: {
        ...meta,
        spanStart: found.start,
        spanEnd: found.end,
        documentVersion: version,
        ...(first === null ? {} : { pageNumber: first }),
        ...(first === null || last === null || last === first ? {} : { lastPage: last }),
      },
    };
  });
}
