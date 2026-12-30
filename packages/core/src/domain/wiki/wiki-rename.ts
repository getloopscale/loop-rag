/**
 * Keeps the links of a wiki after a page is renamed or moved (#356). A link is by name, so the pages
 * that had the old name lose it, and a page that moves to another folder loses its relative links.
 */
import { createWikiLinkResolver, type LinkedPage, type WikiLinkResolver } from './wiki-links.js';
import { findWikilinks, splitHeading, type WikiLink, type WikiLinkPlace } from './wikilink-parser.js';

export interface WikiRename {
  readonly pageId: string;
  /** The name before. The pages have the one after. */
  readonly from: string;
}

export interface WikiRelinker {
  /** The pages with a link that the rename broke. */
  readonly pageIds: readonly string[];
  /** The text of a page with its links as they have to be now. The same text when nothing changes. */
  relink(pageId: string, markdown: string): string;
}

const leafOf = (name: string): string => name.slice(name.lastIndexOf('/') + 1);
const withoutExtension = (name: string): string => name.replace(/\.md$/i, '');
const withExtension = (name: string): string => (/\.md$/i.test(name) ? name : `${name}.md`);

/** `folder/page.md` from the folder of `from`, with `../` where it goes up. */
function relativePath(name: string, from: string): string {
  const target = name.split('/');
  const base = from.split('/').slice(0, -1);
  let shared = 0;
  while (shared < base.length && shared < target.length - 1 && base[shared] === target[shared]) shared += 1;
  return [...base.slice(shared).map(() => '..'), ...target.slice(shared)].join('/');
}

/** What a path of a markdown link cannot have as it is. */
const encoded = (path: string): string =>
  path.replace(/[\s()%?#<>"]/g, (character) =>
    encodeURIComponent(character).replace(/[()]/g, (bracket) => `%${bracket.charCodeAt(0).toString(16)}`),
  );

/** How a page can write a link to the page `name`, the closest to what it wrote first. */
function waysToWrite(link: WikiLink, name: string, from: string): string[] {
  if (link.kind === 'path') {
    const path = withExtension(name);
    const relative = relativePath(path, from);
    return (link.target.startsWith('/') ? [`/${path}`] : [relative, `/${path}`]).map(encoded);
  }
  const { page, heading } = splitHeading(link.target);
  const dressed = (target: string): string =>
    (/\.md$/i.test(page) ? withExtension(target) : withoutExtension(target)) + (heading === null ? '' : `#${heading}`);
  const ways = [name, `/${name}`].map(dressed);
  return page.includes('/') ? ways : [dressed(leafOf(name)), ...ways];
}

export function createWikiRelinker(pages: readonly LinkedPage[], { pageId, from }: WikiRename): WikiRelinker {
  const nameNow = new Map(pages.map((page) => [page.id, page.name]));
  const nameBefore = new Map(nameNow).set(pageId, from);
  const before = createWikiLinkResolver(pages.map(({ id }) => ({ id, name: nameBefore.get(id) ?? '' })));
  const now: WikiLinkResolver = createWikiLinkResolver(pages);

  /** The page a link has to lead to, when it stopped leading there. */
  const lost = (link: WikiLink, holder: string): string | undefined => {
    const target = before(link, nameBefore.get(holder) ?? '');
    return target === undefined || target === now(link, nameNow.get(holder) ?? '') ? undefined : target;
  };

  const rewritten = (place: WikiLinkPlace, holder: string, markdown: string): string | undefined => {
    const target = lost(place, holder);
    if (target === undefined) return undefined;
    const holderName = nameNow.get(holder) ?? '';
    for (const way of waysToWrite(place, nameNow.get(target) ?? '', holderName)) {
      const link = markdown.slice(place.start, place.written.start) + way + markdown.slice(place.written.end, place.end);
      const [read, ...others] = findWikilinks(link);
      // A name with a bracket or a bar cannot be written in every kind of link.
      if (read !== undefined && others.length === 0 && read.end === link.length && now(read, holderName) === target) return link;
    }
    return undefined;
  };

  return {
    pageIds: pages.filter((page) => page.links.some((link) => lost(link, page.id) !== undefined)).map((page) => page.id),
    relink(holder, markdown) {
      let text = '';
      let end = 0;
      for (const place of findWikilinks(markdown)) {
        const link = rewritten(place, holder, markdown);
        if (link === undefined) continue;
        text += markdown.slice(end, place.start) + link;
        end = place.end;
      }
      return text + markdown.slice(end);
    },
  };
}

const LONGEST_CONTEXT = 300;

/** The sentence of a markdown text around a place, in one line. A long one is cut on both sides. */
export function sentenceAround(markdown: string, start: number, end: number): string {
  const before = markdown.slice(0, start);
  const after = markdown.slice(end);
  const opened = Math.max(before.lastIndexOf('\n'), ...[...before.matchAll(/[.!?]\s/g)].map((stop) => stop.index + 1), -1) + 1;
  const closing = /[.!?](?=\s|$)|\n|$/.exec(after);
  const closed = end + (closing === null ? after.length : closing.index + (closing[0] === '\n' ? 0 : closing[0].length));
  const room = Math.max(0, Math.floor((LONGEST_CONTEXT - (end - start)) / 2));
  const from = Math.max(opened, start - room);
  const to = Math.min(closed, end + room);
  const text = markdown.slice(from, to).replace(/^\s*(?:#{1,6}|[-*+>]|\d+[.)])\s+/, '').trim();
  return `${from > opened ? '...' : ''}${text}${to < closed ? '...' : ''}`;
}
