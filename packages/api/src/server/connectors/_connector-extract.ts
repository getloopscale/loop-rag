/**
 * #104 — shared binary-connector extraction: `readFileText`, which reads a scanned PDF
 * with OCR and sets `ocr_gap` when that failed, in ONE place, so the 5 binary connectors (S3/Box/Dropbox/GitHub/M365) stay
 * DRY. The connector `fetch()` is the only point that holds the PDF `buf` (needed for the
 * page-count heuristic), so detection runs here and rides on `SourceContent.ocr_gap` →
 * threaded into `metadata.ocr_gap` by `connector-sync`. Detection is fail-soft
 * (`detectPdfOcrGap` returns false on any error) — a connector never fails a sync over it.
 */
import type { SourceContent } from 'looprag-core/connectors';

import { readFileText } from '../ingest/extract-file.js';

/** Extract a source's text and flag an image-only / scanned PDF (`ocr_gap`). */
export async function extractConnectorSource(
  buf: Buffer,
  mimeType: string,
  name: string,
): Promise<SourceContent> {
  const { text, ocrGap, pageStarts } = await readFileText(buf, mimeType, name);
  return { text, mimeType, ...(ocrGap ? { ocr_gap: true } : {}), ...(pageStarts === undefined ? {} : { page_starts: pageStarts }) };
}
