/**
 * r4-api-documents-file-upload T1.1 — convert uploaded file Buffer to text
 * using the lib's loaders (PDF/MD/HTML/TXT).
 *
 * Per ADR D1: conversion happens at the handler level so the worker
 * receives raw text via the existing source_type='raw' path.
 */
import type { Loader } from '@usetheo/rag/loaders';
import {
  createAudioLoader,
  createCsvLoader,
  createOcrLoader,
  createOfficeLoader,
  createRehypeHtmlLoader,
  createRemarkMdLoader,
  createTxtLoader,
  createUnpdfLoader,
} from '@usetheo/rag/loaders';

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

const MIME_TO_LOADER: Record<string, () => AnyLoader> = {
  'text/plain': createTxtLoader,
  'text/markdown': createRemarkMdLoader,
  'text/html': createRehypeHtmlLoader,
  'application/pdf': createUnpdfLoader,
  // M8 document format breadth — one officeparser loader serves the 3 OOXML mimes.
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': createOfficeLoader, // docx
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': createOfficeLoader, // pptx
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': createOfficeLoader, // xlsx
  'text/csv': createCsvLoader,
  'image/png': createOcrLoader,
  'image/jpeg': createOcrLoader,
  // ROADMAP-v2 M1 — audio ingest via Whisper transcription. OpenAI accepts
  // flac/mp3/mp4/mpeg/m4a/ogg/wav/webm; these are the common browser/upload MIMEs.
  'audio/mpeg': createAudioLoader, // mp3
  'audio/wav': createAudioLoader,
  'audio/x-wav': createAudioLoader,
  'audio/mp4': createAudioLoader, // m4a
  'audio/x-m4a': createAudioLoader,
  'audio/webm': createAudioLoader,
  'audio/ogg': createAudioLoader,
  'audio/flac': createAudioLoader,
};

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
};

export function mimeToContentType(mime: string): string {
  return MODALITY_BY_MIME[mime] ?? 'text';
}

export async function fileToText(buf: Buffer, mime: string, filename: string): Promise<string> {
  const factory = MIME_TO_LOADER[mime];
  if (factory === undefined) {
    throw new FileParseError(`Unsupported file type: ${mime} (file: ${filename})`);
  }

  try {
    const loader = factory();
    const parts: string[] = [];
    for await (const chunk of loader.load(buf)) {
      parts.push(chunk.text);
    }
    return parts.join('\n');
  } catch (err) {
    if (err instanceof FileParseError) throw err;
    throw new FileParseError(
      `Failed to parse ${filename} (${mime}): ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }
}
