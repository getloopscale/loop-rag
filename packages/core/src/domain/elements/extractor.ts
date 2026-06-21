/**
 * `ElementExtractor` — the DIP seam for structured-element extraction
 * (r4-api-elements ADR D2: native-first, interface in the core domain so a
 * future external-layout impl swaps in without touching the ingest service).
 *
 * Per-format impls (markdown/html/text/pdf) are provided to `makeExtractElements`
 * as an injected map; the returned dispatcher routes by `ElementFormat` and
 * fails loud on an unknown format (Unbreakable Rule 8).
 */
import type { Element } from '../../contract/element/index.js';

/** Supported source formats the extractor dispatch can route to (ADR D6). */
export type ElementFormat = 'markdown' | 'html' | 'text' | 'pdf';

/**
 * Extractor input. `content` is a `string` for text formats (markdown/html/text)
 * and a `Uint8Array` for binary formats (pdf — `Buffer extends Uint8Array`).
 */
export interface ElementExtractorInput {
  readonly content: string | Uint8Array;
  readonly documentId: string;
  readonly format: ElementFormat;
}

/** A per-format element extractor. Impls live in `*-extractor.ts` siblings. */
export interface ElementExtractor {
  extract(input: ElementExtractorInput): Promise<Element[]>;
}

/** Thrown when the dispatcher is asked to route a format with no registered impl. */
export class UnknownElementFormatError extends Error {
  override readonly name = 'UnknownElementFormatError';

  constructor(
    public readonly format: string,
    public readonly context?: Record<string, unknown>,
  ) {
    super(`No ElementExtractor registered for format "${format}"`);
  }
}

/**
 * Bind a map of per-format extractors into a single dispatch function (DIP).
 * The returned function routes by `input.format`; a missing impl throws
 * `UnknownElementFormatError` rather than silently returning `[]` (which would
 * mask a routing bug).
 */
export function makeExtractElements(
  impls: Readonly<Record<ElementFormat, ElementExtractor>>,
): (input: ElementExtractorInput) => Promise<Element[]> {
  return async (input: ElementExtractorInput): Promise<Element[]> => {
    const impl = impls[input.format];
    if (impl === undefined) {
      throw new UnknownElementFormatError(input.format, { documentId: input.documentId });
    }
    return impl.extract(input);
  };
}
