/**
 * ROADMAP-v5.md M1 (GraphRAG global-sensemaking, plan ADR D1/D5, T2.1) — the PURE
 * community-report logic: the content-sha cache key, the per-community LLM context,
 * the ported (MIT) report prompt, and the response parser. No I/O — deterministic and
 * unit-testable without an LLM. The prompt + JSON schema are ported from Microsoft
 * GraphRAG's `COMMUNITY_REPORT_PROMPT` (MIT), simplified for our stack (entities only;
 * no claims/covariates). The report_sha is the reuse cache key (ADR-M1-3).
 */
import { createHash } from 'node:crypto';

import type { Message } from '../llm-providers/types.js';

/** Raised when an LLM report response cannot be parsed/validated (Rule 8, typed). */
export class CommunityReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommunityReportError';
  }
}

/** The per-community input to report generation. */
export interface ReportContextInput {
  readonly communityKey: string;
  readonly members: readonly { id: string; name: string }[];
  /** Intra-community relationships (src/dst entity names + weight). May be empty. */
  readonly relationships?: readonly { src: string; dst: string; weight: number }[];
}

/** A validated parsed report (the shape M1 persists). */
export interface ParsedReport {
  readonly title: string;
  readonly summary: string;
  readonly findings: { summary: string; explanation: string }[];
}

/** Default per-community context budget in characters (a tokenizer-free approximation). */
const DEFAULT_CONTEXT_CHARS = 24000;

/**
 * The reuse cache key: a sha256 over the community's STABLE content — sorted member entity
 * ids + sorted source chunk ids. Order-independent → the same community yields the same sha
 * across ingests regardless of row/query order, so an unchanged community reuses its report.
 */
export function reportSha(
  memberEntityIds: readonly string[],
  sourceChunkIds: readonly string[],
): string {
  const payload = JSON.stringify({
    m: [...memberEntityIds].sort(),
    c: [...sourceChunkIds].sort(),
  });
  return createHash('sha256').update(payload).digest('hex');
}

/**
 * Build the LLM context for a community from its member entities, truncated to a char budget
 * (highest-impact first — members are listed in the order the store returns them). Never
 * exceeds `budgetChars`.
 */
export function buildReportContext(input: ReportContextInput, budgetChars = DEFAULT_CONTEXT_CHARS): string {
  const entityLines = input.members.map((m, i) => `${i + 1}. ${m.name}`);
  // Relationships are the higher-signal context (MS GraphRAG feeds edges): sort by weight
  // desc so the most important ties survive truncation first.
  const rels = [...(input.relationships ?? [])].sort((a, b) => b.weight - a.weight);
  const relLines = rels.map((r) => `${r.src} -- ${r.dst} (weight ${r.weight})`);
  const parts = [
    `Community ${input.communityKey}`,
    'Entities that cluster together in this community:',
    entityLines.join('\n'),
  ];
  if (relLines.length > 0) {
    parts.push('Relationships between these entities:', relLines.join('\n'));
  }
  const body = parts.join('\n');
  return body.length > budgetChars ? body.slice(0, budgetChars) : body;
}

const SYSTEM_PROMPT = `You are an AI assistant that helps a human analyst perform information discovery over a knowledge graph. Given a community of related entities, write a comprehensive report about the community.

# Report structure
- TITLE: a short, specific name for the community.
- SUMMARY: an executive summary of the community's overall structure and theme.
- FINDINGS: 3 to 7 key insights about the community. Each finding has a short SUMMARY and a longer EXPLANATION.

# Output
Return ONLY a single valid JSON object, no prose and no markdown fences, with exactly this shape:
{"title": string, "summary": string, "findings": [{"summary": string, "explanation": string}]}
Do not include any text before or after the JSON. Keep the whole report under {max_words} words.`;

/** Build the chat messages for the report LLM call. */
export function reportPromptMessages(context: string, maxWords = 400): Message[] {
  return [
    { role: 'system', content: SYSTEM_PROMPT.replace('{max_words}', String(maxWords)) },
    { role: 'user', content: context },
  ];
}

/** Strip an optional ```json fence and return the JSON substring (LLMs often wrap output). */
function extractJson(text: string): string {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  if (fenced?.[1] !== undefined) return fenced[1].trim();
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

/**
 * Parse + validate an LLM report response into a `ParsedReport`. Throws a typed
 * `CommunityReportError` on malformed JSON or a wrong shape (negative case).
 */
export function parseReportResponse(text: string): ParsedReport {
  let obj: unknown;
  try {
    obj = JSON.parse(extractJson(text));
  } catch {
    throw new CommunityReportError('community report response is not valid JSON');
  }
  if (typeof obj !== 'object' || obj === null) {
    throw new CommunityReportError('community report response is not a JSON object');
  }
  const rec = obj as Record<string, unknown>;
  if (typeof rec['title'] !== 'string' || typeof rec['summary'] !== 'string') {
    throw new CommunityReportError('community report is missing a string title/summary');
  }
  const rawFindings = Array.isArray(rec['findings']) ? rec['findings'] : [];
  const findings = rawFindings
    .filter((f): f is Record<string, unknown> => typeof f === 'object' && f !== null)
    .map((f) => ({
      summary: typeof f['summary'] === 'string' ? f['summary'] : '',
      explanation: typeof f['explanation'] === 'string' ? f['explanation'] : '',
    }))
    .filter((f) => f.summary !== '' || f.explanation !== '');
  return { title: rec['title'], summary: rec['summary'], findings };
}

/** Render the full markdown report content (title + summary + findings) — the embedded text. */
export function renderFullContent(report: ParsedReport): string {
  const findings = report.findings.map((f) => `## ${f.summary}\n\n${f.explanation}`).join('\n\n');
  return `# ${report.title}\n\n${report.summary}${findings ? `\n\n${findings}` : ''}`;
}
