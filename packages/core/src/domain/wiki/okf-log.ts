/**
 * OKF `log.md` builder (M26) — the agent-owned, append-in-place changelog.
 *
 * The Wiki Agent (M25) calls {@link buildLogEntry} at the end of a run and PREPENDS the
 * result to the collection's `log.md` doc (newest first), mirroring the OpenWiki-0.2 /
 * OKF `log.md` convention. Entries use `[[wikilinks]]` so the changelog itself is part of
 * the cross-link graph.
 */
import { slugifyWikiName } from './wikilink-parser.js';

/** One dated changelog block naming the pages a run drafted (deterministic). */
export function buildLogEntry(date: string, drafted: readonly string[]): string {
  const lines = drafted.map((n) => `* Created [[${slugifyWikiName(n)}]]`);
  const body = lines.length > 0 ? lines.join('\n') : '* (no pages drafted)';
  return `## ${date}\n\n${body}\n`;
}

/** Prepend a new entry to an existing log (newest first); create the header if absent. */
export function prependLogEntry(existing: string, entry: string): string {
  const header = '# Directory Update Log\n';
  const prior = existing.startsWith(header) ? existing.slice(header.length).replace(/^\n+/, '') : existing;
  const tail = prior.trim() === '' ? '' : '\n' + prior;
  return `${header}\n${entry}${tail}`;
}
