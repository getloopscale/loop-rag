/**
 * M18 (T1.2) — Atlassian Document Format (ADF) → plain text.
 *
 * Jira Cloud v3 returns `fields.description` and each `comment.body` as an ADF JSON
 * doc tree (`{type:'doc', content:[…]}`), NOT text/HTML. No off-the-shelf flattener
 * exists in any studied reference (llama-index naively stringifies raw ADF — its bug),
 * so this is the one genuinely new algorithm in M18 (blueprint ADR-4): a pure recursive
 * walk. Leaf `text` nodes contribute their `text`; `hardBreak`→newline; `mention`/`emoji`
 * carry their label in `attrs.text`; block nodes get a trailing newline; an UNKNOWN node
 * degrades to the concatenation of its children (never throws). A legacy plain string is
 * passed through unchanged (some endpoints return rendered strings, not ADF).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md § 5 (ADR-4)
 */

/** An ADF node — a recursive JSON tree. Only the fields this extractor reads are typed. */
export interface AdfNode {
  readonly type?: string;
  readonly text?: string;
  readonly content?: readonly AdfNode[];
  readonly attrs?: { readonly text?: string; readonly [k: string]: unknown };
}

/** Block-level node kinds that get a trailing newline (paragraph/list-item boundaries). */
const BLOCK_NODES = new Set(['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock']);

/**
 * Flatten an ADF value to readable plain text. Accepts an ADF node/doc, a legacy string
 * (passed through), or null/undefined (→ ''). Trailing whitespace is trimmed.
 */
export function adfToText(value: AdfNode | string | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value; // legacy rendered string — passthrough
  return stripTrailingBlanks(walk(value)).replace(/\n{3,}/g, '\n\n').trim();
}

/** Drop the spaces and tabs that end each line. A `/[ \t]+\n/g` replace did the same but
 * backtracked quadratically on a long blank run with no newline after it (#321). */
function stripTrailingBlanks(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      let end = line.length;
      while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--;
      return line.slice(0, end);
    })
    .join('\n');
}

function walk(node: AdfNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mention' || node.type === 'emoji') return node.attrs?.text ?? '';
  const children = (node.content ?? []).map(walk).join('');
  // Block-level nodes AND the root `doc` terminate with a newline so items don't run together.
  if (node.type === 'doc' || (node.type !== undefined && BLOCK_NODES.has(node.type))) {
    return `${children}\n`;
  }
  return children; // inline / unknown node → just its children (never throws)
}
