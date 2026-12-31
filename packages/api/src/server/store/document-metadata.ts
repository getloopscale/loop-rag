/**
 * `documents.metadata` holds two kinds of keys: the fields the caller sent and the state the
 * server keeps there, such as the text of the document. These helpers keep a write to one kind
 * from touching the other.
 */
import { isDeepStrictEqual } from 'node:util';

type Metadata = Readonly<Record<string, unknown>>;

/** Keys the server writes. A caller can read them, and only an ingest endpoint can change them. */
const RESERVED_METADATA_KEYS = [
  'raw_content',
  'content_type',
  'okf',
  'ingest_mode',
  'loaded_chunks',
  'job_id',
  'ocr_gap',
  'page_starts',
  'waiting_file',
] as const;

/** The reserved keys that hold the text of the document. A list leaves them out. */
export const TEXT_METADATA_KEYS = ['raw_content', 'loaded_chunks'] as const;

/** Shown in the metadata of a document, and stored in columns of their own (#343). */
export const COLUMN_METADATA_KEYS = [...TEXT_METADATA_KEYS, 'job_id'] as const;

/** What goes in the `metadata` column. */
export function storedMetadata(metadata: Metadata): Record<string, unknown> {
  const next: Record<string, unknown> = { ...metadata };
  for (const key of COLUMN_METADATA_KEYS) delete next[key];
  return next;
}

/** The metadata of a list item: everything but the text of the document. */
export function withoutText(metadata: Metadata): Record<string, unknown> {
  const next: Record<string, unknown> = { ...metadata };
  for (const key of TEXT_METADATA_KEYS) delete next[key];
  return next;
}

/** The reserved keys whose value in `incoming` differs from the stored one. */
export function changedReservedKeys(stored: Metadata, incoming: Metadata): string[] {
  return RESERVED_METADATA_KEYS.filter(
    (key) => key in incoming && !isDeepStrictEqual(incoming[key], stored[key]),
  );
}

/** Replace the caller fields of `stored` with `incoming`, leaving the reserved keys as they are. */
export function replaceCallerMetadata(stored: Metadata, incoming: Metadata): Record<string, unknown> {
  const next: Record<string, unknown> = { ...incoming };
  for (const key of RESERVED_METADATA_KEYS) {
    if (key in stored) next[key] = stored[key];
    else delete next[key];
  }
  return next;
}
