/**
 * Where an item of a connector comes from, as fields of the document with the same names for every
 * source (#544). Who wrote it is personal data: `LOOPRAG_CONNECTOR_AUTHORS=off` leaves the names out.
 */
import type { SourceContent, SourceOrigin, SourceRef } from 'looprag-core/connectors';

/** The fields that a sync writes. A client can send the same ones with a document of its own. */
export const ORIGIN_KEYS = [
  'source_url',
  'source_path',
  'source_author',
  'source_created_at',
  'source_modified_at',
  'source_state',
] as const;

export type OriginMetadata = Partial<Record<(typeof ORIGIN_KEYS)[number], string>>;

const MAX_LENGTH = 500;

export const keepsAuthors = (env: NodeJS.ProcessEnv): boolean => (env['LOOPRAG_CONNECTOR_AUTHORS'] ?? 'on') !== 'off';

/** One line: the text comes from the source, and the prompt shows it next to the passage. */
const line = (value: string | undefined): string | undefined => value?.replace(/\s+/gu, ' ').trim().slice(0, MAX_LENGTH) || undefined;

/** The same form for every source, in UTC, so that a filter can compare them. */
const instant = (value: string | undefined): string | undefined => {
  const time = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
};

export function originMetadata(
  item: Pick<SourceRef, 'origin' | 'modifiedTime'>,
  content: Pick<SourceContent, 'origin'> | undefined,
  authors: boolean,
): OriginMetadata {
  const known = Object.entries(content?.origin ?? {}).filter(([, value]) => value !== undefined);
  const origin: SourceOrigin = { ...item.origin, ...Object.fromEntries(known) };
  const fields: Record<(typeof ORIGIN_KEYS)[number], string | undefined> = {
    source_url: line(origin.url),
    source_path: line(origin.path),
    source_author: authors ? line(origin.author) : undefined,
    source_created_at: instant(origin.createdAt),
    source_modified_at: instant(origin.modifiedAt ?? item.modifiedTime),
    source_state: line(origin.state),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}
