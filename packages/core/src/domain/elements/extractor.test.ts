import { describe, expect, it, vi } from 'vitest';

import type { Element } from '../../contract/element/index.js';

import {
  makeExtractElements,
  UnknownElementFormatError,
  type ElementExtractor,
  type ElementFormat,
} from './extractor.js';

/** A stub extractor that records its calls and returns a fixed result. */
function stubExtractor(result: Element[] = []): ElementExtractor {
  return { extract: vi.fn(async () => result) };
}

describe('makeExtractElements dispatcher (T0.1)', () => {
  it('routes markdown input to the markdown impl only', async () => {
    const markdown = stubExtractor();
    const html = stubExtractor();
    const text = stubExtractor();
    const pdf = stubExtractor();
    const dispatch = makeExtractElements({ markdown, html, text, pdf });

    const input = { content: '# Hi', documentId: 'doc_1', format: 'markdown' as ElementFormat };
    await dispatch(input);

    expect(markdown.extract).toHaveBeenCalledWith(input);
    expect(html.extract).not.toHaveBeenCalled();
    expect(text.extract).not.toHaveBeenCalled();
    expect(pdf.extract).not.toHaveBeenCalled();
  });

  it('throws UnknownElementFormatError on an unknown format', async () => {
    const dispatch = makeExtractElements({
      markdown: stubExtractor(),
      html: stubExtractor(),
      text: stubExtractor(),
      pdf: stubExtractor(),
    });

    await expect(
      dispatch({ content: '<x/>', documentId: 'doc_1', format: 'xml' as ElementFormat }),
    ).rejects.toBeInstanceOf(UnknownElementFormatError);
  });
});
