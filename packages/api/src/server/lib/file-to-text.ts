/**
 * r4-api-documents-file-upload T1.1 — convert uploaded file Buffer to text
 * using the lib's loaders (PDF/MD/HTML/TXT).
 *
 * Per ADR D1: conversion happens at the handler level so the worker
 * receives raw text via the existing source_type='raw' path.
 */
import type { Loader } from '@usetheo/rag/loaders';
import {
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
};

const SUPPORTED_MIMES = new Set(Object.keys(MIME_TO_LOADER));

export function isSupportedMime(mime: string): boolean {
  return SUPPORTED_MIMES.has(mime);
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
