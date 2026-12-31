/**
 * Where a passage stands in its document: the title, then the headings above it.
 *
 * A long document is cut in passages, and only the first one has the title. "There is room for 65
 * cars" does not say of which site, so neither the search nor the model could tell two sites apart.
 */
import type { ChunkedFragment } from '../../chunkers/types.js';

const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/u;
const FENCE = /^\s*(```|~~~)/u;
const MAX_LENGTH = 120;

const cut = (title: string): string => title.slice(0, MAX_LENGTH).trim();

/** The last part of a path, without the extension of the file. */
const titleOfName = (name: string): string => cut((name.split('/').pop() ?? name).replace(/\.[a-z][a-z0-9]{0,4}$/iu, ''));

/** The first line, when it stands as a title: short, with a letter, and not a sentence or a deeper heading. */
function titleOfText(text: string): string | undefined {
  const line = text.trimStart().split('\n', 1)[0]!.trim();
  const heading = HEADING.exec(line);
  if (heading !== null) return heading[1] === '#' ? cut(heading[2]!) : undefined;
  return line.length <= MAX_LENGTH && /\p{L}/u.test(line) && !/[.,;:!?|]$/u.test(line) && line !== text.trim()
    ? line
    : undefined;
}

/** Gives each passage its `headingPath`. A path that the loader already found stays as it is. */
export function withOutline(fragments: readonly ChunkedFragment[], documentName?: string): ChunkedFragment[] {
  const ownTitle = fragments[0] === undefined ? undefined : titleOfText(fragments[0].text);
  const title = ownTitle ?? (documentName === undefined ? undefined : titleOfName(documentName));
  const headings: { level: number; text: string }[] = [];
  let fenced = false;

  return fragments.map((fragment, index) => {
    // A passage that opens with a heading is not in the section before it.
    const opening = fenced ? null : HEADING.exec(fragment.text.trimStart().split('\n', 1)[0]!);
    if (opening !== null && opening[2] !== '') {
      while (headings.length > 0 && headings.at(-1)!.level >= opening[1]!.length) headings.pop();
    }
    const path = [
      ...(title === undefined || title === '' || (index === 0 && ownTitle !== undefined) ? [] : [title]),
      ...headings.map((heading) => heading.text).filter((text) => text !== title),
    ];
    for (const line of fragment.text.split('\n')) {
      if (FENCE.test(line)) fenced = !fenced;
      const heading = fenced ? null : HEADING.exec(line);
      if (heading === null || heading[2] === '') continue;
      const level = heading[1]!.length;
      while (headings.length > 0 && headings.at(-1)!.level >= level) headings.pop();
      headings.push({ level, text: cut(heading[2]!) });
    }
    if (path.length === 0 || fragment.meta.headingPath !== undefined) return fragment;
    return { ...fragment, meta: { ...fragment.meta, headingPath: path } };
  });
}

/** Where a passage comes from, as the model reads it. */
export function originOf(documentName: string, headingPath: unknown): string {
  const path = Array.isArray(headingPath) ? headingPath.filter((part): part is string => typeof part === 'string') : [];
  return (path[0] === titleOfName(documentName) ? path : [documentName, ...path]).join(' > ');
}

/** The path as one line. It is also what `chunks.section_title` holds. */
export const sectionOf = (headingPath: readonly string[] | undefined): string | null =>
  headingPath === undefined || headingPath.length === 0 ? null : headingPath.join(' > ');

/** The section that a passage of the document `from` has in `to`, a document with the same text (#546). */
export function sectionInCopy(section: string | null, from: string, to: string): string | null {
  const title = titleOfName(from);
  const isUnderName = title !== '' && (section === title || section?.startsWith(`${title} > `) === true);
  return isUnderName ? titleOfName(to) + section.slice(title.length) : section;
}

/** What the embedder reads for a passage. The stored text of the passage does not change. */
export const embeddedText = (text: string, section: string | null): string =>
  section === null ? text : `${section}\n\n${text}`;
