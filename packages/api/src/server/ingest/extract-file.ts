/** What an uploaded file becomes: its text, and the metadata the worker reads to index it. */
import type { fileToText as FileToText } from './file-to-text.js';
import { fileToChunks, fileToText, isHiResMime, mimeToContentType } from './file-to-text.js';
import { detectPdfOcrGap } from './ocr-gap.js';

export interface FileToExtract {
  readonly bytes: Buffer;
  readonly mime: string;
  readonly name: string;
  readonly mode: string;
  readonly videoLoaders?: Parameters<typeof FileToText>[3];
}

export interface ExtractedFile {
  readonly content: string;
  /** Set by the server, and never taken from the caller. */
  readonly metadata: {
    readonly ingest_mode: string;
    readonly content_type: string;
    /** The passages as JSON, when the mode keeps tables and images apart from the text. */
    readonly loaded_chunks?: string;
    /** A scanned PDF whose text was not read (#103). */
    readonly ocr_gap?: true;
  };
}

/** Throws `FileParseError` when the file cannot be read. */
export async function extractFile({ bytes, mime, name, mode, videoLoaders }: FileToExtract): Promise<ExtractedFile> {
  let content: string;
  let loadedChunks: string | undefined;
  if (mode === 'hi_res' && isHiResMime(mime)) {
    const chunks = await fileToChunks(bytes, mime, name);
    content = chunks.map((chunk) => chunk.text).join('\n');
    loadedChunks = JSON.stringify(chunks);
  } else {
    content = await fileToText(bytes, mime, name, videoLoaders);
  }
  const ocrGap = await detectPdfOcrGap({ mime, buf: bytes, text: content });
  if (ocrGap) {
    // eslint-disable-next-line no-console -- structured stderr signal; the gap must not be silent
    console.error(
      `[ingest] ocr_gap detected (${name}): image-only PDF — body not extracted; enable docling-OCR (LOOPRAG_DOCLING_URL + ingest_mode=hi_res) to OCR it`,
    );
  }
  return {
    content,
    metadata: {
      ingest_mode: mode,
      content_type: mimeToContentType(mime),
      ...(loadedChunks === undefined ? {} : { loaded_chunks: loadedChunks }),
      ...(ocrGap ? { ocr_gap: true as const } : {}),
    },
  };
}
