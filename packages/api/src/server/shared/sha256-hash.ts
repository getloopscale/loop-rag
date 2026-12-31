import { createHash } from 'node:crypto';

/** SHA-256 in hexadecimal. A string is hashed as UTF-8. */
export function sha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * What tells an uploaded file that is sent again. The text of a file that waits for OCR is not known yet, so
 * it is the same file in the same mode.
 */
export const hashOfUpload = (upload: { readonly bytes: Uint8Array; readonly mode: string; readonly content: string; readonly waits: boolean }): string =>
  upload.waits ? sha256(`${upload.mode}:${sha256(upload.bytes)}`) : sha256(upload.content);
