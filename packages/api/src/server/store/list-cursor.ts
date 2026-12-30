/** Where a page of a list starts: right after this document, in order of creation. */
export interface ListCursor {
  /** ISO time as the store keeps it. PostgreSQL has microseconds, which a Date would lose. */
  readonly created_at: string;
  readonly id: string;
}

const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$/;

export function encodeListCursor(cursor: ListCursor): string {
  return Buffer.from(JSON.stringify([cursor.created_at, cursor.id])).toString('base64url');
}

/** Undefined when the text is not a cursor this server made. */
export function decodeListCursor(encoded: string): ListCursor | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!Array.isArray(value) || value.length !== 2) return undefined;
    const [createdAt, id] = value as unknown[];
    if (typeof createdAt !== 'string' || typeof id !== 'string') return undefined;
    if (!CURSOR_TIME.test(createdAt) || Number.isNaN(Date.parse(createdAt))) return undefined;
    return { created_at: createdAt, id };
  } catch {
    return undefined;
  }
}
