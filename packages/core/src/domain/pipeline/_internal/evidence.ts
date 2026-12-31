/**
 * Chooses the passages that an answer is written from, and searches again for what is missing.
 *
 * A search returns what is close to the question, which is not the same as what answers it: next to
 * the guide of the right site comes the guide of a site with almost the same name. And one search
 * finds one thing, while "which of the two sites is larger" needs a passage of each. So before the
 * answer, the model marks the passages it needs and asks for further searches. The answer also gets
 * the passages next to those, because what completes a passage is often in the one after it.
 */
import type { ScoredChunk } from 'looprag-contract/chunk';

import type { GenerateOptions, LlmResponse } from '../../llm-providers/types.js';
import { neighbourPassages } from '../../retrievers/neighbour-passages.js';
import { DEFAULT_TOP_K, queryImpl } from '../query.js';
import type { AnswerOptions, EvidenceTrial, PipelineDeps } from '../types.js';

import { formatChunksForPrompt } from './citations.js';

/**
 * The least passages of the first search. The model chooses from them, so the caller does not get them all.
 * The right document is often not among the first few, and nothing later makes up for one never seen (#496).
 */
export const FIRST_TOP_K = 50;

/** How many times the model may ask for further searches. */
export const MAX_ROUNDS = 2;

/** How many searches it may ask for at once. */
export const MAX_SEARCHES = 3;

/** How many passages the model may choose. The rest of what was found of a chosen document is added after it. */
export const MAX_CHOSEN = 10;

/** A few of each document leave room for a second document, which is what answers most often miss (#496). */
export const MAX_CHOSEN_PER_DOCUMENT = 3;

/** The passages of a further search. The model drops what it does not need, so more of them only cost tokens. */
const FURTHER_TOP_K = 10;

/** The passages of a search for all of something: a total of the first few would look like the whole. */
const ALL_TOP_K = 50;

/** How many passages to read around. The ones after them are the least close to the question. */
const READ_AROUND = 10;

/** Like the prompt of the answer, each sentence here was measured. See `prompt.ts`. */
export const EVIDENCE_PROMPT = `You choose the evidence for a question. Someone else answers it from the passages you choose, and sees nothing else. Each passage starts with a marker like [abc1234], followed by the document and the section it comes from in parentheses.

Reply with these lines and nothing else.

USE: the markers of the passages that the answer needs, or "none".
- Choose each passage that helps to answer, the most useful first: up to ${MAX_CHOSEN}, and up to ${MAX_CHOSEN_PER_DOCUMENT} of one document. A question about all of something has no such limit.
- When you doubt whether a passage helps, choose it. The answer can ignore a passage that it does not need, and cannot use one that you left out. When several documents deal with the question, choose from each of them.
- Keep each passage that leads from one fact to the next, such as the one that says where something happened before the one about that place.
- Leave out a passage about another place, person, product, period or activity than the question asks about, also when the names are almost the same. When the passages have two names that differ in one letter or one accent, they are two different things, and only the one written as in the question counts.
- A rule that covers the case of the question is evidence.
- When a newer passage replaced another, choose the one in force. When two passages disagree and nothing says which one is in force, choose both.

ALL: a short search for all of something. It returns many passages. Write this line before any SEARCH when the question asks for a list, a count or a total, or says "all" or "which ones". You see only the first few passages, so there may be more of the same even when these look complete. Leave the line out only when this search was already made, and then choose every passage of the group.

SEARCH: a short search for one thing that is still missing, in the language of the question.
- Write one to ${MAX_SEARCHES} of these lines, only when the chosen passages do not answer the whole question. When you choose no passage, always write one, with other words than the question.
- Search for each document, place or item apart, and use the names that the passages gave you.
- For something with a number or a code, write only what it is and that number, such as "invoice 4417".`;

export const DISAGREEING_CHOICE_RULE =
  '- When two passages disagree about the same thing, choose both, so that the answer can say which one changed last.';

/** Asks for the passages of each part of the question, and not of the question as a whole (#541). */
export const PARTS_RULE = `- First find the parts of the question: each thing, person, period or condition that it asks about. Then choose for each part. No part stays without a passage when one deals with it.`;

/** How much to add of what was found and not chosen: about 3,000 tokens. */
export const CLOSEST_CHARACTERS = 12_000;

/**
 * The closest passage of each document that was found and not chosen. The document that an answer lacks is
 * most often among the first of them (#541), and a second passage of one document would take its place.
 */
function closestOfTheRest(found: readonly ScoredChunk[], given: readonly ScoredChunk[]): ScoredChunk[] {
  const documents = new Set(given.map((passage) => passage.document_id));
  let left = CLOSEST_CHARACTERS;
  const added: ScoredChunk[] = [];
  for (const passage of found) {
    if (documents.has(passage.document_id)) continue;
    left -= passage.text.length;
    if (left < 0) break;
    documents.add(passage.document_id);
    added.push(passage);
  }
  return added;
}

/** The passages of each document together and in its order. The first document stays the first. */
function inTheOrderOfTheDocument(passages: readonly ScoredChunk[]): ScoredChunk[] {
  const byDocument = new Map<string, ScoredChunk[]>();
  for (const passage of passages) {
    const known = byDocument.get(passage.document_id);
    if (known === undefined) byDocument.set(passage.document_id, [passage]);
    else known.push(passage);
  }
  return [...byDocument.values()].flatMap((ofOne) => ofOne.sort((a, b) => a.index - b.index));
}

/** The options of the first search of an answer. */
export function firstSearch(opts: AnswerOptions): AnswerOptions {
  return { ...opts, top_k: Math.max(opts.top_k ?? 0, FIRST_TOP_K) };
}

/** What a refusal shows of the first search: as many passages as the caller asked for. */
export function closest(found: ScoredChunk[], opts: AnswerOptions): ScoredChunk[] {
  return found.slice(0, opts.top_k ?? DEFAULT_TOP_K);
}

/** The options of the calls of one step. A model that the caller names is the one of every step. */
export function withModel(options: GenerateOptions, model: string | undefined): GenerateOptions {
  return options.model !== undefined || model === undefined ? options : { ...options, model };
}

export type Usage = LlmResponse['usage'];

export function addUsage(a: Usage, b: Usage): Usage {
  if (a === undefined || b === undefined) return a ?? b;
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

interface Choice {
  readonly markers: readonly string[];
  readonly searches: readonly Search[];
}

interface Search {
  readonly text: string;
  readonly all: boolean;
}

/** What the reply chose, or `undefined` when it is not in the form that was asked for. */
export function readChoice(reply: string): Choice | undefined {
  const values = (label: string): string[] =>
    [...reply.matchAll(new RegExp(`^\\s*${label}:(.*)$`, 'gmu'))].map((match) => match[1]!.trim());
  const use = values('USE');
  const searches = [
    ...values('ALL').map((text) => ({ text, all: true })),
    ...[...new Set(values('SEARCH'))].map((text) => ({ text, all: false })),
  ];
  if (use.length === 0 && searches.length === 0) return undefined;
  return {
    markers: use.join(' ').toLowerCase().match(/[a-z0-9_]{7,8}/gu) ?? [],
    searches: searches.filter(({ text }) => text !== '').slice(0, MAX_SEARCHES),
  };
}

export interface Evidence {
  /**
   * What to answer from, in the order to try: the chosen passages, then everything that was found.
   * The second one is for a refusal, because the choice may have left out what the answer needs.
   */
  readonly attempts: readonly ScoredChunk[][];
  readonly usage: Usage;
}

/** The passages to answer from, out of those that the first search found and of further searches. */
export async function gatherEvidence(
  deps: PipelineDeps,
  question: string,
  first: ScoredChunk[],
  opts: AnswerOptions,
  generateOpts: GenerateOptions,
): Promise<Evidence> {
  const chosen = new Map<string, ScoredChunk>();
  const seen = new Map(first.map((passage) => [passage.id, passage]));
  const trials = deps.trials ?? new Set<EvidenceTrial>();
  const rules = [...(trials.has('parts') ? [PARTS_RULE] : []), ...(trials.has('origins') ? [DISAGREEING_CHOICE_RULE] : [])];
  const system = EVIDENCE_PROMPT.replace('\n- Choose each', () => ['', ...rules, '- Choose each'].join('\n'));
  const layout = { showOrigins: trials.has('origins') };
  let candidates = first;
  let usage: Usage;
  const search = ({ text, all }: Search): Promise<ScoredChunk[]> => {
    const size = Math.max(opts.top_k ?? 0, all ? ALL_TOP_K : FURTHER_TOP_K);
    return queryImpl(deps, text, {
      ...opts,
      top_k: size,
      rerank_top_n: size,
      ...(opts.further_strategy !== undefined && { strategy: opts.further_strategy }),
    });
  };

  // Without this the model cannot tell whether what it sees is all there is.
  let made = '';
  for (let round = 0; ; round += 1) {
    const shown = [...chosen.values(), ...candidates];
    const { text, shortIdMap } = formatChunksForPrompt(shown, layout);
    const reply = await deps.llmProvider.generate(
      [
        { role: 'system', content: system },
        { role: 'user', content: `Passages:\n${text}\n\n${made}Question: ${question}` },
      ],
      generateOpts,
    );
    usage = addUsage(usage, reply.usage);
    const choice = readChoice(reply.text);
    if (choice === undefined) return { attempts: [[...seen.values()]], usage };
    for (const marker of choice.markers) {
      const passage = shortIdMap.get(marker);
      if (passage !== undefined) chosen.set(passage.id, passage);
    }
    // Nothing chosen and nothing asked for would be a refusal after a single search by meaning.
    const searches =
      round === 0 && chosen.size === 0 && choice.searches.length === 0 ? [{ text: question, all: false }] : choice.searches;
    if (searches.length === 0 || round === MAX_ROUNDS) break;

    made += searches.map(({ text, all }) => `${all ? 'ALL' : 'SEARCH'} already made: ${text}\n`).join('');
    const found = await Promise.all(searches.map(search));
    const offered = new Map<string, ScoredChunk>();
    for (const passage of found.flat()) {
      if (trials.has('again') ? chosen.has(passage.id) : seen.has(passage.id)) continue;
      if (!seen.has(passage.id)) seen.set(passage.id, passage);
      offered.set(passage.id, passage);
    }
    candidates = [...offered.values()];
    if (candidates.length === 0) break;
  }
  const found = [...seen.values()];
  // The rest of a chosen document costs little, and often has the sentence next to the chosen one.
  const documents = new Set([...chosen.values()].map((passage) => passage.document_id));
  const evidence = found.filter((passage) => documents.has(passage.document_id));
  const arranged = trials.has('ordered') ? inTheOrderOfTheDocument : (passages: ScoredChunk[]): ScoredChunk[] => passages;
  const withNeighbours = async (passages: ScoredChunk[], around: Iterable<ScoredChunk>): Promise<ScoredChunk[]> => {
    const read = await neighbourPassages(deps.pool, [...around].slice(0, READ_AROUND), opts);
    const known = new Set(passages.map((passage) => passage.id));
    return arranged([...passages, ...read.filter((passage) => !known.has(passage.id))]);
  };
  if (evidence.length === 0) return { attempts: [await withNeighbours(found, first)], usage };
  const rest = trials.has('closest') ? closestOfTheRest(found, evidence) : [];
  const attempt = [...(await withNeighbours(evidence, chosen.values())), ...rest];
  if (evidence.length === found.length) return { attempts: [attempt], usage };
  return { attempts: [attempt, await withNeighbours(found, [...chosen.values(), ...first])], usage };
}
