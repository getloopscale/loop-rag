/**
 * r4-api-documents-file-upload T1.1 — convert uploaded file Buffer to text
 * using the lib's loaders (PDF/MD/HTML/TXT).
 *
 * Per ADR D1: conversion happens at the handler level so the worker
 * receives raw text via the existing source_type='raw' path.
 */
import type { VideoMode } from 'looprag-contract/document';
import type { DoclingConvert, Loader } from 'looprag-core/loaders';
import {
  createAudioLoader,
  createCsvLoader,
  createDoclingConvert,
  createDoclingLoader,
  createHtmlMarkdownLoader,
  createOcrLoader,
  createOfficeLoader,
  createTxtLoader,
  createUnpdfLoader,
  createVideoLoader,
} from 'looprag-core/loaders';

/**
 * ROADMAP-v3 M4 — the optional docling `hi_res` PDF backend. Returns a `convert` ONLY when
 * `LOOPRAG_DOCLING_URL` is configured (opt-in); absent in dev / for non-adopters, so the PDF
 * path is byte-for-byte unchanged. Injectable in tests.
 */
function defaultDoclingConvert(): DoclingConvert | undefined {
  const url = process.env['LOOPRAG_DOCLING_URL'];
  return url ? createDoclingConvert(url) : undefined;
}

export class FileParseError extends Error {
  constructor(
    message: string,
    public override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'FileParseError';
  }
}

// Loader<Buffer> and Loader<Buffer | string> are both assignable to Loader<Buffer>
// since Buffer extends both input types.
type AnyLoader = Loader<Buffer> | Loader<Buffer | string>;

/** ROADMAP-v2 M4 — loader factories accept an optional `{ textOnly }` so the fast tier can
 * request the cheap text-only path. Factories that don't support it ignore the arg. */
interface LoaderFactoryOptions {
  textOnly?: boolean;
  /** Of a PDF, with `textOnly`: read its scanned pages with OCR. */
  readScans?: boolean;
}
type LoaderFactory = (opts?: LoaderFactoryOptions) => AnyLoader;

const MIME_TO_LOADER: Record<string, LoaderFactory> = {
  'text/plain': createTxtLoader,
  // Markdown is stored as it came: its headings, lists and tables are what a search needs.
  'text/markdown': createTxtLoader,
  'text/html': createHtmlMarkdownLoader,
  'application/pdf': createUnpdfLoader,
  // M8 document format breadth — one officeparser loader serves the 3 OOXML mimes.
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': createOfficeLoader, // docx
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': createOfficeLoader, // pptx
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': createOfficeLoader, // xlsx
  'text/csv': createCsvLoader,
  // OCR loader has no `textOnly` option — wrap as a 0-arg factory so it fits LoaderFactory.
  'image/png': () => createOcrLoader(),
  'image/jpeg': () => createOcrLoader(),
  // ROADMAP-v2 M1 — audio ingest via Whisper transcription. OpenAI accepts
  // flac/mp3/mp4/mpeg/m4a/ogg/wav/webm; these are the common browser/upload MIMEs.
  // ADR D6: thread the real extension + MIME to the loader so a wav/m4a/flac upload
  // is not presented to Whisper as `audio.mp3`.
  'audio/mpeg': audioLoaderFor('mp3', 'audio/mpeg'),
  'audio/wav': audioLoaderFor('wav', 'audio/wav'),
  'audio/x-wav': audioLoaderFor('wav', 'audio/x-wav'),
  'audio/mp4': audioLoaderFor('m4a', 'audio/mp4'),
  'audio/x-m4a': audioLoaderFor('m4a', 'audio/x-m4a'),
  'audio/webm': audioLoaderFor('webm', 'audio/webm'),
  'audio/ogg': audioLoaderFor('ogg', 'audio/ogg'),
  'audio/flac': audioLoaderFor('flac', 'audio/flac'),
  // ROADMAP-v2 M2 — video ingest: audio track → Whisper (accepts the container),
  // visual track → ffmpeg frames → OCR. Default mode audio_video; the caller can
  // override via the `video_mode` form field (threaded through the loaderMap seam).
  'video/mp4': videoLoaderFor('video/mp4'),
  'video/webm': videoLoaderFor('video/webm'),
  'video/ogg': videoLoaderFor('video/ogg'),
  'video/quicktime': videoLoaderFor('video/quicktime'),
};

/** Container extension per video MIME (for the audio track's Whisper filename hint). */
const VIDEO_MIME_EXT: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
};

/** ADR D6 — build an audio loader whose default provider labels the file with the
 * real extension + MIME (Whisper otherwise assumes mp3 from the default filename). */
function audioLoaderFor(ext: string, mime: string): () => AnyLoader {
  return () => createAudioLoader({ filename: `audio.${ext}`, mimeType: mime });
}

/** ROADMAP-v2 M2 — build a video loader for a MIME, optionally with a caller mode
 * (default `audio_video`), labelled with the real container ext + MIME for the audio
 * track's Whisper call (ADR D5/D6). */
function videoLoaderFor(mime: string, mode?: VideoMode): () => AnyLoader {
  // ext resolved lazily inside the closure so this factory can be referenced in
  // MIME_TO_LOADER before VIDEO_MIME_EXT is initialized (no TDZ at module load).
  return () =>
    createVideoLoader({
      filename: `video.${VIDEO_MIME_EXT[mime] ?? 'mp4'}`,
      mimeType: mime,
      ...(mode !== undefined ? { mode } : {}),
    });
}

/** ROADMAP-v2 M2 — a single-entry loader map that overrides one video MIME with a
 * caller-selected `VideoMode`, threaded into `fileToText`'s `loaderMap` seam by the
 * multipart handler. `fileToText` only looks up the uploaded MIME, so a one-entry map
 * is sufficient. */
export function videoLoaderMapFor(mime: string, mode: VideoMode): Record<string, () => AnyLoader> {
  return { [mime]: videoLoaderFor(mime, mode) };
}

const SUPPORTED_MIME_SET = new Set(Object.keys(MIME_TO_LOADER));

/** Single source of truth for the supported-mime list (EC-1: the 422 error
 * body in documents.ts MUST derive from this, never a hardcoded list). */
export const SUPPORTED_MIMES: readonly string[] = Object.keys(MIME_TO_LOADER);

export function isSupportedMime(mime: string): boolean {
  return SUPPORTED_MIME_SET.has(mime);
}

/**
 * ROADMAP-v2 M0 — map an upload MIME to the per-chunk modality persisted in
 * `chunks.content_type`. The upload MIME is the modality authority at the API
 * boundary (the handler extracts text via `fileToText`, collapsing the loader's
 * own `meta.contentType`, so the worker cannot recover modality from the stored
 * raw text — it must be threaded from here). Image MIMEs → `image`; everything
 * else → `text`. M1/M2/M3 extend this map (audio / video / table).
 */
const MODALITY_BY_MIME: Record<string, string> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  // ROADMAP-v2 M1 — audio uploads are transcribed; their chunks are `audio`.
  'audio/mpeg': 'audio',
  'audio/wav': 'audio',
  'audio/x-wav': 'audio',
  'audio/mp4': 'audio',
  'audio/x-m4a': 'audio',
  'audio/webm': 'audio',
  'audio/ogg': 'audio',
  'audio/flac': 'audio',
  // ROADMAP-v2 M2 — video uploads are indexed (transcript + frame OCR); chunks are `video`.
  'video/mp4': 'video',
  'video/webm': 'video',
  'video/ogg': 'video',
  'video/quicktime': 'video',
};

export function mimeToContentType(mime: string): string {
  return MODALITY_BY_MIME[mime] ?? 'text';
}

/**
 * ROADMAP-v2 M3 — MIMEs whose loader emits a HETEROGENEOUS document (text +
 * table and/or image chunks with per-chunk `content_type`). For these the upload
 * MUST preserve the structured chunks (persisted + replayed by the worker) so the
 * per-chunk modality survives; flattening to text would collapse them to `text`.
 * Homogeneous modalities (image/audio/video) use the document-level `content_type`
 * (MODALITY_BY_MIME) and need no structured sidecar.
 */
const HI_RES_MIMES: ReadonlySet<string> = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

export function isHiResMime(mime: string): boolean {
  return HI_RES_MIMES.has(mime);
}

/**
 * Run the MIME's loader and return the structured chunks (`{ text, contentType?,
 * table? }[]`) — the loader's per-chunk modality is preserved (unlike `fileToText`
 * which flattens). Used at upload for hi-res MIMEs; the worker replays these.
 */
export interface LoadedChunkDto {
  text: string;
  contentType?: string;
  table?: { rows: string[][]; columns?: string[] };
  /** Of a PDF. Absent when docling read it. */
  page?: number;
}

/** Collect a loader's chunks into the DTO shape (shared by the default + docling paths). */
async function collectChunks(loader: AnyLoader, buf: Buffer): Promise<LoadedChunkDto[]> {
  const out: LoadedChunkDto[] = [];
  for await (const chunk of loader.load(buf)) {
    out.push({
      text: chunk.text,
      ...(chunk.meta.contentType !== undefined ? { contentType: chunk.meta.contentType } : {}),
      ...(chunk.meta.table !== undefined ? { table: chunk.meta.table } : {}),
      ...(chunk.meta.pageNumber !== undefined ? { page: chunk.meta.pageNumber } : {}),
    });
  }
  return out;
}

export async function fileToChunks(
  buf: Buffer,
  mime: string,
  filename: string,
  loaderMap: Record<string, LoaderFactory> = MIME_TO_LOADER,
  // ROADMAP-v2 M4 — the fast tier requests the text-only loader path (skip OCR/images/tables).
  // `with scans` adds the OCR of the scanned pages of a PDF, and nothing else.
  textOnly: boolean | 'with scans' = false,
  // ROADMAP-v3 M4 — optional docling hi_res backend for PDF (opt-in via LOOPRAG_DOCLING_URL).
  doclingConvert: DoclingConvert | undefined = defaultDoclingConvert(),
): Promise<LoadedChunkDto[]> {
  const factory = loaderMap[mime];
  if (factory === undefined) {
    throw new FileParseError(`Unsupported file type: ${mime} (file: ${filename})`);
  }
  try {
    // ROADMAP-v3 M4 — hi_res (non-textOnly) PDF routes to docling when configured; a docling
    // failure DEGRADES to the default extraction (fail-soft, D4) — never a lost document.
    if (textOnly === false && mime === 'application/pdf' && doclingConvert !== undefined) {
      try {
        return await collectChunks(createDoclingLoader({ convert: doclingConvert }), buf);
      } catch (doclingErr) {
        // eslint-disable-next-line no-console -- stderr warning; non-fatal degrade to the default PDF path
        console.error(
          `[file-to-text] docling hi_res failed (${filename}), degrading to the default PDF path:`,
          doclingErr instanceof Error ? doclingErr.message : String(doclingErr),
        );
      }
    }
    const options = textOnly === 'with scans' ? { textOnly: true, readScans: true } : { textOnly };
    return await collectChunks(factory(textOnly === false ? undefined : options), buf);
  } catch (err) {
    if (err instanceof FileParseError) throw err;
    throw new FileParseError(
      `Failed to parse ${filename} (${mime}): ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }
}

export interface TextWithPages {
  readonly text: string;
  /** Where each page starts in the text. Absent when the file has no pages. */
  readonly pageStarts?: readonly (readonly [offset: number, page: number | null])[];
}

export function joinChunks(chunks: readonly LoadedChunkDto[], separator: string): TextWithPages {
  const pageStarts: [number, number | null][] = [];
  let text = '';
  for (const [n, chunk] of chunks.entries()) {
    if (n > 0) text += separator;
    const page = chunk.page ?? null;
    if (n === 0 || pageStarts.at(-1)?.[1] !== page) pageStarts.push([text.length, page]);
    text += chunk.text;
  }
  return pageStarts.some(([, page]) => page !== null) ? { text, pageStarts } : { text };
}

export async function fileToText(
  buf: Buffer,
  mime: string,
  filename: string,
  // Test seam (DI): override the loader dispatch map so a failure path (e.g. a
  // throwing audio transcription) can be exercised deterministically WITHOUT
  // mutating global env. Production callers omit it and use the real registry.
  loaderMap: Record<string, LoaderFactory> = MIME_TO_LOADER,
): Promise<string> {
  // fileToText is the fast-tier extraction: text-only (skip OCR/images/tables).
  const chunks = await fileToChunks(buf, mime, filename, loaderMap, true);
  return chunks.map((c) => c.text).join('\n');
}
