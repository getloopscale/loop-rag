/**
 * Shared filename → MIME resolution for connectors whose provider does not return a
 * reliable Content-Type (S3 M15, Dropbox v4-M0, GitHub v4-M2). Extracted at the third
 * use (rule-of-three, DRY) so the supported-format list lives in ONE place — a
 * `mime-types` dependency is redundant for this small, fixed set (Rule 9 rung 4/5).
 *
 * NOTE: this is the TEXT-DOCUMENT set. S3 (`s3-connector.ts`) deliberately keeps its OWN,
 * SUPERSET map that also includes image types (`.png`/`.jpg`) for its OCR path — a different
 * requirement (different knowledge), so it is NOT force-merged here (DRY is about knowledge,
 * not lines). Adding images here would change Dropbox/GitHub to attempt-then-fail on images.
 */
import { extname } from 'node:path';

const EXT_TO_MIME: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
};

/** Resolve a filename/path to a supported MIME, or `undefined` (→ the caller skips it). */
export function mimeFromName(name: string): string | undefined {
  return EXT_TO_MIME[extname(name).toLowerCase()];
}
