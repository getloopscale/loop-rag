/**
 * OKF `index.md` builder (M26) — deterministic progressive disclosure, ZERO LLM.
 *
 * Materializes the wiki's virtual tree into an OKF index: pages grouped by top-level
 * category (from the `path` dirname or the first `categories` entry), each rendered as
 * `* [Title](path) — description` from the frontmatter alone. Regenerated on every read
 * (never stored + trusted), so it can NEVER drift from the frontmatter. This is exactly the
 * OpenWiki-0.2 recipe: "deterministically generate index.md by extracting the description
 * field from the front matter".
 */
export interface OkfIndexPage {
  readonly name: string;
  readonly path?: string;
  readonly description?: string;
  readonly categories?: readonly string[];
}

const UNGROUPED = 'Ungrouped';

function categoryOf(p: OkfIndexPage): string {
  if (typeof p.path === 'string' && p.path.includes('/')) return p.path.split('/')[0] ?? UNGROUPED;
  if (p.categories !== undefined && p.categories.length > 0) return p.categories[0] ?? UNGROUPED;
  return UNGROUPED;
}

export function buildOkfIndex(pages: readonly OkfIndexPage[]): string {
  if (pages.length === 0) return '';

  const groups = new Map<string, OkfIndexPage[]>();
  for (const p of pages) {
    const cat = categoryOf(p);
    const bucket = groups.get(cat) ?? [];
    bucket.push(p);
    groups.set(cat, bucket);
  }

  // Categories alphabetical, with 'Ungrouped' forced last.
  const cats = [...groups.keys()].sort((a, b) => {
    if (a === UNGROUPED) return 1;
    if (b === UNGROUPED) return -1;
    return a.localeCompare(b);
  });

  const sections = cats.map((cat) => {
    const items = [...(groups.get(cat) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    const lines = items.map((p) => {
      const target = p.path ?? p.name;
      const desc = typeof p.description === 'string' && p.description !== '' ? ` — ${p.description}` : '';
      return `* [${p.name}](${target})${desc}`;
    });
    return `# ${cat}\n\n${lines.join('\n')}`;
  });

  return sections.join('\n\n') + '\n';
}
