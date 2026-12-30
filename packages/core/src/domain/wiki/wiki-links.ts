/**
 * Which page each link of a wiki leads to. The map of links and `/v1/wiki/drift` read it, and the
 * console applies the same rules when a page is open.
 */
import { normalizeOkfPath } from './okf-path.js';
import { slugifyWikiName, splitHeading, type WikiLink } from './wikilink-parser.js';

export interface LinkedPage {
  readonly id: string;
  /** The path of the page in its collection, such as `policies/holidays.md`. */
  readonly name: string;
  /** As the page writes them, from `parseWikilinks`. */
  readonly links: readonly WikiLink[];
}

export interface ResolvedWikiLinks {
  /** One per pair of pages and direction, by id. */
  readonly links: readonly { readonly from: string; readonly to: string }[];
  /** The links that lead to no page, with the slug of the page that would answer them. */
  readonly missing: readonly { readonly from: string; readonly target: string }[];
}

const folderOf = (name: string): string => name.slice(0, name.lastIndexOf('/') + 1);

/** The places a link can mean, from the first to try to the last. */
function placesOf(target: string, page: string): string[] {
  const fromRoot = normalizeOkfPath(target);
  if (target.startsWith('/')) {
    // An OKF bundle keeps its pages in `/pages/`, and here they are at the root.
    return [fromRoot, fromRoot.replace(/^pages\//, '')].map(slugifyWikiName);
  }
  return [normalizeOkfPath(folderOf(page) + target), fromRoot].map(slugifyWikiName);
}

type Named = Pick<LinkedPage, 'id' | 'name'>;

/** Keeps the first page of each slug, so the answer does not depend on how many there are. */
function index(pages: readonly Named[], nameOf: (page: Named) => string): Map<string, string> {
  const bySlug = new Map<string, string>();
  for (const page of pages) {
    const slug = slugifyWikiName(nameOf(page));
    if (slug !== '' && !bySlug.has(slug)) bySlug.set(slug, page.id);
  }
  return bySlug;
}

/** The page a link of the page named `from` leads to, by id. */
export type WikiLinkResolver = (link: WikiLink, from: string) => string | undefined;

/** The page a link names, without its heading. */
const pageNamedBy = (link: WikiLink): string => (link.kind === 'name' ? splitHeading(link.target).page : link.target);

export function createWikiLinkResolver(pages: readonly Named[]): WikiLinkResolver {
  const byPath = index(pages, (page) => page.name);
  const byLeaf = index(pages, (page) => page.name.slice(folderOf(page.name).length));

  const pageOf = (kind: WikiLink['kind'], target: string, from: string): string | undefined => {
    const place = placesOf(target, from).find((candidate) => byPath.has(candidate));
    if (place !== undefined) return byPath.get(place);
    return kind === 'name' ? byLeaf.get(slugifyWikiName(target)) : undefined;
  };
  // A page whose name has the `#` comes first.
  return (link, from) => pageOf(link.kind, link.target, from) ?? pageOf(link.kind, pageNamedBy(link), from);
}

export function resolveWikiLinks(pages: readonly LinkedPage[]): ResolvedWikiLinks {
  const pageOf = createWikiLinkResolver(pages);
  const links: { from: string; to: string }[] = [];
  const missing: { from: string; target: string }[] = [];
  for (const page of pages) {
    const reached = new Set<string>();
    const absent = new Set<string>();
    for (const link of page.links) {
      const target = pageNamedBy(link);
      // `[[#heading]]` is a place in the page itself.
      if (target.trim() === '') continue;
      const to = pageOf(link, page.name);
      if (to === page.id) continue;
      if (to !== undefined) {
        reached.add(to);
        continue;
      }
      // A name has no folder, and a path does.
      const wanted = link.kind === 'name' ? slugifyWikiName(target) : placesOf(target, page.name)[0];
      if (wanted !== undefined && wanted !== '') absent.add(wanted);
    }
    for (const to of reached) links.push({ from: page.id, to });
    for (const target of absent) missing.push({ from: page.id, target });
  }
  return { links, missing };
}
