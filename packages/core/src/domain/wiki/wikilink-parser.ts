/**
 * Open Wiki / OKF (Open Knowledge Format, 2026) — deterministic wikilink parser.
 *
 * Given a wiki page's markdown body, extracts the links to OTHER wiki pages: `[[target]]` /
 * `[[target|label]]` and `[label](path/to/page.md)`. External (http/https/mailto), anchor (`#...`)
 * and image (`![]`) links are ignored, and so is what is written inside code. Which page a link
 * leads to depends on the other pages, so `wiki-links.ts` decides it.
 */

/**
 * The form in which two names are the same page. Letters and digits of any script count, and so do the
 * signs after a letter that make another name of it, as in `C`, `C++` and `C#` (#355).
 */
export function slugifyWikiName(nameOrTarget: string): string {
  return nameOrTarget
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Café -> Cafe
    .normalize('NFC')
    .replace(/\.md$/i, '')
    .toLowerCase()
    .replace(/(?<![\p{L}\p{N}+#])[+#]+/gu, '-')
    .replace(/[^\p{L}\p{M}\p{N}+#]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

// The character classes below also exclude the bracket that opens the construct (`[` in a
// target or label, `(` in a link target). When they could cross it, a run of unclosed
// brackets backtracked quadratically on page content (#321): every start scanned to the end.
// `[[target]]` or `[[target|label]]` — the target is the first segment (Obsidian order).
const WIKILINK_RE = /\[\[([^[\]|]+)(?:\|[^[\]]*)?\]\]/g;
// `[label](target)` and `![alt](target)` — group 1 marks images, group 2 is the target.
const MD_LINK_RE = /(!?)\[[^[\]]*\]\(([^()\s]+)(?:\s+"[^"]*")?\)/g;

/** Fenced blocks, closed or running to the end of the page, and inline code. */
const CODE_RE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))|`[^`\n]*`/gm;

/**
 * A link as the page writes it: the name of a page (`[[name]]`) or the path to one
 * (`[label](path.md)`). A name keeps its heading (`[[name#heading]]`): only the other pages tell whether
 * the `#` is part of the name.
 */
export interface WikiLink {
  readonly kind: 'name' | 'path';
  readonly target: string;
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path; // A stray `%` is part of the name.
  }
}

/** The links of a markdown body to wiki pages, each once: the names first, then the paths. */
export function parseWikilinks(markdown: string): readonly WikiLink[] {
  const text = markdown.replace(CODE_RE, ' ');
  const found = new Map<string, WikiLink>();
  const push = (kind: WikiLink['kind'], raw: string): void => {
    const target = raw.trim();
    if (slugifyWikiName(target) !== '') found.set(`${kind}:${target}`, { kind, target });
  };

  for (const m of text.matchAll(WIKILINK_RE)) push('name', m[1] ?? '');
  for (const m of text.matchAll(MD_LINK_RE)) {
    if (m[1] === '!') continue; // image
    const target = m[2] ?? '';
    if (/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) continue; // external / anchor / protocol-relative
    const path = target.split(/[?#]/)[0] ?? '';
    if (/\.md$/i.test(path)) push('path', decoded(path));
  }
  return [...found.values()];
}

/** `Plan#Rules` as the page `Plan` and its heading `Rules`. `C#` has no heading. */
export function splitHeading(target: string): { readonly page: string; readonly heading: string | null } {
  const at = target.indexOf('#');
  const heading = at === -1 ? '' : target.slice(at + 1).trim();
  return heading === '' ? { page: target, heading: null } : { page: target.slice(0, at), heading };
}
