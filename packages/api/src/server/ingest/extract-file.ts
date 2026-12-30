/** What an uploaded file becomes: its text, and the metadata the worker reads to index it. */
import { pdfPageCount } from 'looprag-core/loaders';

import { fileToChunks, isHiResMime, joinChunks, mimeToContentType, type fileToText, type TextWithPages } from './file-to-text.js';
import { detectPdfOcrGap } from './ocr-gap.js';

export interface FileToExtract {
  readonly bytes: Buffer;
  readonly mime: string;
  readonly name: string;
  readonly mode: string;
  readonly videoLoaders?: Parameters<typeof fileToText>[3];
}

export interface ExtractedFile {
  readonly content: string;
  /** Set by the server, and never taken from the caller. */
  readonly metadata: {
    readonly ingest_mode: string;
    readonly content_type: string;
    /** The passages as JSON, when the mode keeps tables and images apart from the text. */
    readonly loaded_chunks?: string;
    /** A part of a scanned PDF could not be read (#103). */
    readonly ocr_gap?: true;
    /** Where each page of a PDF starts in the text (#363). */
    readonly page_starts?: TextWithPages['pageStarts'];
  };
}

/** The PDF loader reads this many pictures of a document and no more. */
const PICTURES_READ = 50;

/**
 * The text of a file, by the light path. A PDF with next to no text is a scan, and its pages are read
 * with OCR (#471). `ocrGap` says that some of it could still not be read (#103).
 *
 * Throws `FileParseError` when the file cannot be read.
 */
export async function readFileText(
  bytes: Buffer,
  mime: string,
  name: string,
  loaders?: Parameters<typeof fileToText>[3],
): Promise<TextWithPages & { readonly ocrGap: boolean }> {
  const light = joinChunks(await fileToChunks(bytes, mime, name, loaders, true), '\n');
  if (!(await detectPdfOcrGap({ mime, buf: bytes, text: light.text }))) return { ...light, ocrGap: false };

  const chunks = await fileToChunks(bytes, mime, name);
  // Docling answers with one document, and no part of it says that it came from a picture.
  const read = joinChunks(chunks, '\n\n');
  const nothingNew = read.text.trim().length <= light.text.trim().length;
  const ocrGap = nothingNew || (await pdfPageCount(bytes)) > PICTURES_READ;
  if (ocrGap) {
    // eslint-disable-next-line no-console -- structured stderr signal; the gap must not be silent
    console.error(`[ingest] ocr_gap detected (${name}): a part of this PDF has no text that OCR could read`);
  }
  return { ...(nothingNew ? light : read), ocrGap };
}

/** Throws `FileParseError` when the file cannot be read. */
export async function extractFile({ bytes, mime, name, mode, videoLoaders }: FileToExtract): Promise<ExtractedFile> {
  let read: TextWithPages;
  let loadedChunks: string | undefined;
  let ocrGap: boolean;
  if (mode === 'hi_res' && isHiResMime(mime)) {
    const chunks = await fileToChunks(bytes, mime, name);
    read = joinChunks(chunks, '\n');
    loadedChunks = JSON.stringify(chunks);
    ocrGap = await detectPdfOcrGap({ mime, buf: bytes, text: read.text });
  } else {
    ({ ocrGap, ...read } = await readFileText(bytes, mime, name, videoLoaders));
  }
  return {
    content: read.text,
    metadata: {
      ingest_mode: mode,
      content_type: mimeToContentType(mime),
      ...(loadedChunks === undefined ? {} : { loaded_chunks: loadedChunks }),
      ...(ocrGap ? { ocr_gap: true as const } : {}),
      ...(read.pageStarts === undefined ? {} : { page_starts: read.pageStarts }),
    },
  };
}
