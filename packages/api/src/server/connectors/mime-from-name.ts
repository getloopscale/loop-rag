/**
 * Shared filename → MIME resolution for connectors whose provider does not return a
 * reliable Content-Type (S3 M15, Dropbox v4-M0, GitHub v4-M2). Extracted at the third
 * use (rule-of-three, DRY) so the supported-format list lives in ONE place — a
 * `mime-types` dependency is redundant for this small, fixed set (Rule 9 rung 4/5).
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
