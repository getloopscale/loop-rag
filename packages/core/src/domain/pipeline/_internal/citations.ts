/**
 * Marker-based citation extraction — pure functions.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T2.1 + blueprint D3 / Q8:
 *  - `formatChunksForPrompt(chunks)` injects `[shortId]` markers into the
 *    LLM prompt; the LLM is instructed (via T2.2 prompt) to cite using
 *    these markers verbatim.
 *  - `extractCitations(text, shortIdMap)` runs regex over the LLM emission
 *    to recover chunk_ids. Mirrors r2r `extract_citations` pattern
 *    (`.../r2r/py/core/utils/__init__.py:29-52`) — proven 5+ years in
 *    production; deterministic given LLM follows marker discipline.
 *  - EC-3 absorbed: short_id collision handling — when two chunks share
 *    the same last-7-char shortId, the second falls back to last-8-char
 *    discriminator. Both prompt and shortIdMap stay consistent so
 *    `extractCitations` recovers both chunk_ids on round-trip.
 *  - R3.1 upgrade path (DEFERRED): structured-output via OpenAI
 *    `response_format: { type: 'json_schema' }` would force model to emit
 *    `{ chunk_id: string }[]` directly. Marker approach chosen for R1.5
 *    because: zero extra LLM calls + stub provider can emit markers
 *    verbatim → full Goal SMART gate (c) determinism.
 */

import type { Citation } from 'looprag-contract/answer';
import type { ScoredChunk } from 'looprag-contract/chunk';

import type { EvidenceTrial } from '../types.js';

import { originOf } from './outline.js';

export interface FormattedChunks {
  /** Prompt-ready text — each chunk on its own line, prefixed with
   * `[shortId] (document > heading)`. Newline-separated for readability in LLM context. */
  text: string;
  /** Map from shortId (7 or 8 char marker token) to the originating
   * ScoredChunk — caller threads this into `extractCitations`. */
  shortIdMap: Map<string, ScoredChunk>;
}

/** Derive a short marker token from a cuid2 chunk_id. The last 7 chars are
 * URL-safe lowercase-alpha-num (cuid2 character set) — regex-compatible.
 * Per R0.1 D2 + D10, chunk IDs are `chk_` + 24-char cuid2 body. */
export function shortIdFor(chunkId: string): string {
  return chunkId.slice(-7);
}

/** `[abc1234]`, and also the passages that a model writes together: `[abc1234, def5678]`. */
const CITATION_PATTERN = /\[([a-z0-9_]{7,8}(?:\s*[,;]\s*[a-z0-9_]{7,8})*)\]/gi;

/** Between two passages of a document with text between them that is not there. */
const MISSING_TEXT = '[...]';

/** What the prompt shows next to the text of a passage. Both are being measured, and off by default. */
export interface PromptLayout {
  /** Marks where a document has text between two of its passages that is not there. */
  readonly showGaps?: boolean;
  /** Shows the place, the author and the date that a connector or a client gave with the document. */
  readonly showOrigins?: boolean;
}

export const promptLayout = (trials: ReadonlySet<EvidenceTrial> | undefined): PromptLayout => ({
  showGaps: trials?.has('ordered') === true,
  showOrigins: trials?.has('origins') === true,
});

/** One line without square brackets, because these come from outside and a marker is written with them. */
const field = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/gu, ' ').replaceAll('[', '(').replaceAll(']', ')').trim().slice(0, 200) : '';

function sourceOf(metadata: ScoredChunk['document_metadata']): string {
  const [path, author] = [field(metadata['source_path']), field(metadata['source_author'])];
  const day = (key: string): string | undefined => /^\d{4}-\d{2}-\d{2}/u.exec(field(metadata[key]))?.[0];
  const [changed, written] = [day('source_modified_at'), day('source_created_at')];
  const date = changed !== undefined ? `; last changed on ${changed}` : written !== undefined ? `; written on ${written}` : '';
  return `${path && `; from ${path}`}${author && `; by ${author}`}${date}`;
}

export function formatChunksForPrompt(
  chunks: ScoredChunk[],
  { showGaps = false, showOrigins = false }: PromptLayout = {},
): FormattedChunks {
  const shortIdMap = new Map<string, ScoredChunk>();
  const lines: string[] = [];
  let before: ScoredChunk | undefined;
  for (const chunk of chunks) {
    if (showGaps && before?.document_id === chunk.document_id && chunk.index !== before.index + 1) lines.push(MISSING_TEXT);
    before = chunk;
    const source = showOrigins ? sourceOf(chunk.document_metadata) : '';
    const passage = `(${originOf(chunk.document_name, chunk.metadata['headingPath'])}${source})\n${chunk.text}`;
    const shortId = shortIdFor(chunk.id);
    if (shortIdMap.has(shortId)) {
      // EC-3 collision discriminator: use last 8 chars as alternate key.
      const altId = chunk.id.slice(-8);
      shortIdMap.set(altId, chunk);
      lines.push(`[${altId}] ${passage}`);
    } else {
      shortIdMap.set(shortId, chunk);
      lines.push(`[${shortId}] ${passage}`);
    }
  }
  return { text: lines.join('\n\n'), shortIdMap };
}

/** Where the passage is in its document. A passage indexed by an earlier release does not have it. */
function placeOf({
  spanStart: start,
  spanEnd: end,
  documentVersion: version,
  pageNumber: page,
  lastPage,
}: ScoredChunk['metadata']): Partial<Citation> {
  if (typeof start !== 'number' || typeof end !== 'number' || typeof version !== 'number') return {};
  return {
    version,
    span: { start, end },
    ...(typeof page === 'number' ? { page } : {}),
    ...(typeof lastPage === 'number' ? { last_page: lastPage } : {}),
  };
}

export function extractCitations(
  text: string,
  shortIdMap: Map<string, ScoredChunk>,
): Citation[] {
  if (!text) return [];
  const seen = new Set<string>();
  const citations: Citation[] = [];
  for (const marker of [...text.matchAll(CITATION_PATTERN)].flatMap((match) => match[1]!.split(/\s*[,;]\s*/))) {
    const shortId = marker.toLowerCase();
    if (seen.has(shortId)) continue;
    seen.add(shortId);
    // shortIdMap keys are stored as-emitted (preserve their case).
    // We do a case-insensitive lookup by checking both as-is and lowercase.
    const chunk = shortIdMap.get(shortId) ?? shortIdMap.get(marker);
    if (!chunk) continue; // ignore hallucinated markers
    citations.push({ document_id: chunk.document_id, chunk_id: chunk.id, quote: chunk.text, ...placeOf(chunk.metadata) });
  }
  return citations;
}
