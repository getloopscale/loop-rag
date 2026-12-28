/**
 * Lets the model search again when the passages it has do not answer the question.
 *
 * One search finds one thing. A question such as "which of the two sites is larger" needs a passage
 * of each, and the answer to a first search may name what to look for next. The model asks by
 * replying with `SEARCH:` lines instead of an answer. After `MAX_ROUNDS`, or when a search brings
 * nothing new, it gets the prompt that only allows an answer or a refusal.
 */
import type { ScoredChunk } from 'looprag-contract/chunk';

import { queryImpl } from '../query.js';
import type { AnswerOptions, PipelineDeps } from '../types.js';

/** How many times the model may ask before it has to answer. */
export const MAX_ROUNDS = 2;

/** How many searches one reply may ask for. */
export const MAX_SEARCHES = 3;

const SIGNAL = 'SEARCH:';

/** The searches a reply asks for, or `undefined` when the reply is an answer or a refusal. */
export function searchesIn(reply: string): string[] | undefined {
  if (!reply.trimStart().startsWith(SIGNAL)) return undefined;
  const searches = reply
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(SIGNAL))
    .map((line) => line.slice(SIGNAL.length).trim())
    .filter((search) => search !== '');
  return [...new Set(searches)].slice(0, MAX_SEARCHES);
}

/** Whether a reply that is still arriving can ask for a search, so that nothing of it is shown yet. */
export function mayBeSearch(start: string): boolean {
  const text = start.trimStart();
  return text.startsWith(SIGNAL) || SIGNAL.startsWith(text);
}

/** The passages with those the searches found added at the end, or `undefined` when there is none new. */
export async function searchFurther(
  deps: PipelineDeps,
  passages: readonly ScoredChunk[],
  searches: readonly string[],
  opts: AnswerOptions,
): Promise<ScoredChunk[] | undefined> {
  const found = await Promise.all(searches.map((search) => queryImpl(deps, search, opts)));
  const known = new Map(passages.map((passage) => [passage.id, passage]));
  for (const passage of found.flat()) if (!known.has(passage.id)) known.set(passage.id, passage);
  return known.size > passages.length ? [...known.values()] : undefined;
}
