/**
 * Native element-extraction composition (r4-api-elements). Wires the four
 * per-format extractors into a single dispatch via `makeExtractElements`. This
 * is the production entrypoint the API's element-ingest orchestrator calls.
 */
import type { Element } from '../../contract/element/index.js';

import { makeExtractElements, type ElementExtractorInput } from './extractor.js';
import { HtmlElementExtractor } from './html-extractor.js';
import { MarkdownElementExtractor } from './markdown-extractor.js';
import { PdfElementExtractor, type PdfReader } from './pdf-extractor.js';
import { TextElementExtractor } from './text-extractor.js';


/**
 * Build the native, zero-external-service element extractor dispatch.
 * `pdfReader` is injectable for tests; defaults to the unpdf-backed reader.
 */
export function createNativeExtractElements(
  pdfReader?: PdfReader,
): (input: ElementExtractorInput) => Promise<Element[]> {
  return makeExtractElements({
    markdown: new MarkdownElementExtractor(),
    html: new HtmlElementExtractor(),
    text: new TextElementExtractor(),
    pdf: pdfReader ? new PdfElementExtractor(pdfReader) : new PdfElementExtractor(),
  });
}
