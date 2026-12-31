/** What an uploaded file becomes: its text, and the metadata the worker reads to index it. */
import { scannedPages } from 'looprag-core/loaders';

import {
  fileToChunks,
  isHiResMime,
  joinChunks,
  mimeToContentType,
  type fileToText,
  type LoadedChunkDto,
  type TextWithPages,
} from './file-to-text.js';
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

/** The scanned pages of a PDF. Empty for another file, and for a PDF whose pictures cannot be opened. */
async function scansOf(
  bytes: Buffer,
  mime: string,
  name: string,
  chunks: readonly LoadedChunkDto[],
  most?: number,
): Promise<number[]> {
  if (mime !== 'application/pdf') return [];
  const chars = new Map<number | undefined, number>();
  for (const { page, text, contentType } of chunks) {
    if (contentType !== 'image') chars.set(page, (chars.get(page) ?? 0) + text.length);
  }
  try {
    return await scannedPages(bytes, (page) => chars.get(page) ?? 0, most);
  } catch (err) {
    // eslint-disable-next-line no-console -- structured stderr signal; the text of the file stays
    console.error(`[ingest] cannot look for scanned pages (${name}):`, err instanceof Error ? err.message : String(err));
    return [];
  }
}

/** Whether a scanned page gave no text. Docling does not say the page of a passage, so it cannot tell. */
function missesScan(scans: readonly number[], chunks: readonly LoadedChunkDto[]): boolean {
  if (chunks.length > 0 && chunks.every(({ page }) => page === undefined)) return false;
  const read = new Set(chunks.filter(({ contentType }) => contentType === 'image').map(({ page }) => page));
  return scans.some((page) => !read.has(page));
}

function warnOfGap(name: string): void {
  // eslint-disable-next-line no-console -- structured stderr signal; the gap must not be silent
  console.error(`[ingest] ocr_gap detected (${name}): a part of this PDF has no text that OCR could read`);
}

/**
 * The text of a file, by the light path. The scanned pages of a PDF are read with OCR: all the file
 * when it has next to no text (#471), or only those pages (#529). `ocrGap` says that some of it could
 * still not be read (#103).
 *
 * Throws `FileParseError` when the file cannot be read.
 */
export async function readFileText(
  bytes: Buffer,
  mime: string,
  name: string,
  loaders?: Parameters<typeof fileToText>[3],
): Promise<TextWithPages & { readonly ocrGap: boolean }> {
  const lightChunks = await fileToChunks(bytes, mime, name, loaders, true);
  const light = joinChunks(lightChunks, '\n');
  const scans = await scansOf(bytes, mime, name, lightChunks);
  const mostlyScanned = await detectPdfOcrGap({ mime, buf: bytes, text: light.text });
  if (!mostlyScanned && scans.length === 0) return { ...light, ocrGap: false };

  const chunks = mostlyScanned
    ? await fileToChunks(bytes, mime, name)
    : await fileToChunks(bytes, mime, name, loaders, 'with scans');
  const read = joinChunks(chunks, '\n\n');
  const nothingNew = read.text.trim().length <= light.text.trim().length;
  const ocrGap = nothingNew || missesScan(scans, chunks);
  if (ocrGap) warnOfGap(name);
  return { ...(nothingNew ? light : read), ocrGap };
}

/** What the upload can tell before OCR. */
export interface UploadedText extends ExtractedFile {
  /** The worker has to read the file: only OCR gives the rest of its text (#540). */
  readonly waits: boolean;
}

/**
 * Reads a file as far as an upload can: OCR takes seconds for each page, so it is left to the worker.
 * Throws `FileParseError` when the file cannot be read.
 */
export async function extractAtUpload(file: FileToExtract): Promise<UploadedText> {
  const { bytes, mime, name, mode } = file;
  const waiting = (content: string): UploadedText => ({
    content,
    metadata: { ingest_mode: mode, content_type: mimeToContentType(mime) },
    waits: true,
  });
  if (mimeToContentType(mime) === 'image') return waiting('');
  if (mime !== 'application/pdf' && !(mode === 'hi_res' && isHiResMime(mime))) {
    return { ...(await extractFile(file)), waits: false };
  }
  const chunks = await fileToChunks(bytes, mime, name, undefined, true);
  const { text } = joinChunks(chunks, '\n');
  const waits =
    mode === 'hi_res' ||
    (await scansOf(bytes, mime, name, chunks, 1)).length > 0 ||
    (await detectPdfOcrGap({ mime, buf: bytes, text }));
  return waits ? waiting(text) : { ...(await extractFile(file)), waits: false };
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
    // A scan with few words is read when OCR found them.
    const nothingRead = !chunks.some(({ contentType }) => contentType === 'image');
    ocrGap =
      (nothingRead && (await detectPdfOcrGap({ mime, buf: bytes, text: read.text }))) ||
      missesScan(await scansOf(bytes, mime, name, chunks), chunks);
    if (ocrGap) warnOfGap(name);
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
