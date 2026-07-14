/**
 * Operation Dulce global corpus chunker (ROADMAP-v8 M0 T1.2, ADR D2).
 *
 * Deterministically chunks the vendored, MIT-synthetic Operation Dulce narrative
 * (`.claude/knowledge-base/references/graphrag/docs/data/operation_dulce/…`,
 * READ-ONLY) into a `{documents:[{id,text}]}` corpus for the global-sensemaking
 * stratum. Splits on paragraph boundaries only (never mid-paragraph), carries the
 * current chapter heading as chunk context, and accumulates paragraphs up to a
 * character target so communities can form (chunking mid-entity would prevent
 * that). No LLM, no I/O beyond the single source read — pure + reproducible.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface DulceDoc {
  readonly id: string;
  readonly text: string;
}

const SRC =
  '../../../../../.claude/knowledge-base/references/graphrag/docs/data/operation_dulce/Operation Dulce v2 1 1.md';

/** Soft character ceiling per chunk — accumulate whole paragraphs up to this. */
const CHUNK_TARGET_CHARS = 900;

/** A scene-break marker in the source (`\*` on its own line). Not narrative content. */
function isSeparator(p: string): boolean {
  return /^\\+\*$/.test(p);
}

function mintId(index: number): string {
  return `doc-dulce-${String(index).padStart(3, '0')}`;
}

/**
 * Chunk the Operation Dulce narrative into coherent, chapter-aware documents.
 * Deterministic: same source → byte-identical output.
 */
export function chunkDulce(): DulceDoc[] {
  const path = fileURLToPath(new URL(SRC, import.meta.url));
  const raw = readFileSync(path, 'utf8');
  const paras = raw
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !isSeparator(p));

  const docs: DulceDoc[] = [];
  let heading = '';
  let buffer: string[] = [];
  let bufChars = 0;

  const flush = (): void => {
    if (buffer.length === 0) return;
    const body = buffer.join('\n\n');
    const text = heading ? `${heading}\n\n${body}` : body;
    docs.push({ id: mintId(docs.length + 1), text });
    buffer = [];
    bufChars = 0;
  };

  for (const p of paras) {
    if (p.startsWith('#')) {
      // A heading closes the current chunk and becomes context for the next.
      flush();
      heading = p.replace(/^#+\s*/, '').trim();
      continue;
    }
    buffer.push(p);
    bufChars += p.length;
    if (bufChars >= CHUNK_TARGET_CHARS) flush();
  }
  flush();
  return docs;
}
