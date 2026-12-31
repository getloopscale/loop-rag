import type { DocumentFailure } from 'looprag-contract/document';
import { ChunkerError } from 'looprag-core/chunkers';
import { EmbedderError } from 'looprag-core/embedders';
import { LoaderError } from 'looprag-core/loaders';

import { FileParseError } from './file-to-text.js';
import { isPassingFailure } from '../queue/ingest-recovery.js';

/** The document has nothing to index. */
export class NoTextError extends Error {
  override readonly name = 'NoTextError';
}

/**
 * What the caller reads when a document fails (#350). The text of the error stays in the log of the
 * worker: it can have an address, a credential or a part of the document.
 */
export function toDocumentFailure(error: unknown): DocumentFailure {
  if (error instanceof NoTextError) return { code: 'no_text', message: 'The document has no text to index.' };
  if (isPassingFailure(error)) {
    return { code: 'temporarily_unavailable', message: 'A part of the service was unavailable for too long. Retry the document.' };
  }
  if (error instanceof EmbedderError) {
    return { code: 'embedding_failed', message: 'The embedding model refused the text of the document.' };
  }
  if (error instanceof LoaderError || error instanceof ChunkerError || error instanceof FileParseError) {
    return { code: 'unreadable', message: 'The text of the document could not be read.' };
  }
  return { code: 'internal_error', message: 'The document could not be indexed. The log of the worker has the reason.' };
}
