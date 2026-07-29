/**
 * LLM-backed groundedness grader (M0, ADR D1).
 *
 * Reuses the existing `LlmProvider.generate()` (no port expansion, zero new
 * deps): asks the LLM the verbatim Self-RAG groundedness question and parses a
 * binary yes/no from the reply. An ungradeable reply raises `GraderError` (the
 * caller fail-softs per ADR D3).
 *
 * Prompt adopted verbatim from the discovery blueprint § T3-b
 * (.claude/knowledge-base/references/langgraph/examples/rag/langgraph_self_rag.ipynb).
 */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import type { GenerateOptions, LlmProvider, Message } from '../llm-providers/types.js';

import { GraderError, type GradeOptions, type Grader } from './types.js';

/** Verbatim groundedness grader prompt (blueprint § T3-b) + an output directive. */
export const GROUNDEDNESS_SYSTEM_PROMPT =
  'You are a grader assessing whether an LLM generation is grounded in / supported by a set of retrieved facts. ' +
  "Give a binary score 'yes' or 'no'. 'Yes' means that the answer is grounded in / supported by the set of facts. " +
  "Respond with only the single word 'yes' or 'no'.";

/** Verbatim CRAG relevance grader prompt (blueprint § T3-a) + an output directive. */
export const RELEVANCE_SYSTEM_PROMPT =
  'You are a grader assessing relevance of retrieved documents to a user question. ' +
  'If the documents contain keyword(s) or semantic meaning related to the question, grade them as relevant. ' +
  "Give a binary score 'yes' or 'no' to indicate whether the documents are relevant to the question. " +
  "Respond with only the single word 'yes' or 'no'.";

function facts(chunks: readonly ScoredChunk[]): string {
  return chunks.map((c) => c.text).join('\n\n');
}

/** Parse a binary yes/no verdict. Prefers a verdict anchored at the START of the
 * reply (the prompt asks for "only the single word yes or no"); falls back to the
 * first standalone token only if there is no leading verdict — this avoids a
 * mis-parse when a verbose reply buries the real verdict after other yes/no words
 * (e.g. "the answer says yes but is not grounded: no"). */
function parseBinary(text: string): boolean | null {
  const m = /^\W*(yes|no)\b/i.exec(text) ?? /\b(yes|no)\b/i.exec(text);
  if (m === null) return null;
  return m[1]!.toLowerCase() === 'yes';
}

/**
 * Per-call options forwarded to the LLM (v9-M3 review F-wire-3).
 *
 * `workspaceId` is what makes the grader resolve the SAME per-`(provider, workspace)`
 * circuit as the completion it grades. Omitted keys stay OMITTED rather than becoming
 * `undefined`: a literal `workspaceId: undefined` would be a real circuit under a fake
 * key once `exactOptionalPropertyTypes` stops guarding the call site.
 */
function generateOptsFrom(opts: GradeOptions): GenerateOptions {
  return {
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : {}),
  };
}


/**
 * M10 T2.1 — prompt de *answer relevancy* (resposta-vs-pergunta).
 *
 * Segue a forma dos prompts que já existem aqui: instrução + diretiva de saída de uma
 * palavra. O `llama-index` usa um formato `[RESULT] <int>` neste avaliador; adotamos o
 * binário porque é o que o `parseBinary` deste arquivo já sabe ler — trazer um segundo
 * formato de saída significaria um segundo parser, e dois parsers divergem.
 */
const ANSWER_RELEVANCE_PROMPT =
  "You are grading whether a RESPONSE is relevant to the QUESTION that was asked. " +
  "Ignore whether the response is factually correct or well supported — judge ONLY " +
  "whether it addresses what was asked. " +
  "Give a binary score 'yes' or 'no'. " +
  "Respond with only the single word 'yes' or 'no'.";

/**
 * M10 T2.1 — prompt de *correctness*, escala 1–5 com âncoras.
 *
 * As âncoras são o que torna a escala reproduzível entre execuções: sem elas, "3" quer
 * dizer coisas diferentes a cada chamada. Copiadas em espírito de `correctness.py:35-41`
 * do llama-index, reescritas aqui.
 */
const CORRECTNESS_PROMPT =
  "You are grading a RESPONSE against a REFERENCE answer for the given QUESTION. " +
  "Score from 1 to 5, where: 1 means the response is not relevant to the question; " +
  "2 or 3 means it is relevant but contains a mistake; " +
  "4 or 5 means it is relevant and correct. " +
  "Respond with only the single digit.";

/**
 * Extrai a nota 1–5. Devolve `null` quando não há dígito na faixa — e `null` vira
 * `GraderError` no chamador, nunca `0` ou `NaN`: uma nota inventada é pior que uma falha,
 * porque entra silenciosamente na média (`rules/error-handling.md § 2`).
 */
function parseScore1to5(text: string): number | null {
  const m = /\b([1-5])\b/.exec(text);
  return m === null ? null : Number(m[1]);
}

/** Build a groundedness grader backed by an `LlmProvider`. */
export function createLlmGrader(llmProvider: LlmProvider): Grader {
  return {
    async gradeGroundedness(
      answer: string,
      chunks: readonly ScoredChunk[],
      opts: GradeOptions = {},
    ): Promise<boolean> {
      // EC: an answer cannot be grounded in an empty fact set — no LLM call.
      if (chunks.length === 0) return false;

      const messages: Message[] = [
        { role: 'system', content: GROUNDEDNESS_SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Set of facts:\n\n${facts(chunks)}\n\nLLM generation: ${answer}`,
        },
      ];
      const result = await llmProvider.generate(messages, generateOptsFrom(opts));
      const verdict = parseBinary(result.text);
      if (verdict === null) {
        throw new GraderError(`ungradeable grader reply: ${result.text.slice(0, 80)}`);
      }
      return verdict;
    },

    async gradeRelevance(
      question: string,
      chunks: readonly ScoredChunk[],
      opts: GradeOptions = {},
    ): Promise<boolean> {
      // EC: empty retrieval cannot be relevant — no LLM call.
      if (chunks.length === 0) return false;

      const messages: Message[] = [
        { role: 'system', content: RELEVANCE_SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Question: ${question}\n\nRetrieved documents:\n\n${facts(chunks)}`,
        },
      ];
      const result = await llmProvider.generate(messages, generateOptsFrom(opts));
      const verdict = parseBinary(result.text);
      if (verdict === null) {
        throw new GraderError(`ungradeable relevance reply: ${result.text.slice(0, 80)}`);
      }
      return verdict;
    },

    async gradeAnswerRelevance(
      question: string,
      answer: string,
      opts: GradeOptions = {},
    ): Promise<boolean> {
      // Resposta vazia não pode ser relevante — e não vale uma chamada de LLM.
      // Mesma economia que `gradeRelevance` faz para recuperação vazia.
      if (answer.trim() === '') return false;

      const messages: Message[] = [
        { role: 'system', content: ANSWER_RELEVANCE_PROMPT },
        { role: 'user', content: `Question: ${question}\n\nResponse: ${answer}` },
      ];
      const result = await llmProvider.generate(messages, generateOptsFrom(opts));
      const verdict = parseBinary(result.text);
      if (verdict === null) {
        throw new GraderError(
          `ungradeable answer-relevance reply: ${result.text.slice(0, 80)}`,
        );
      }
      return verdict;
    },

    async gradeCorrectness(
      question: string,
      answer: string,
      reference: string,
      opts: GradeOptions = {},
    ): Promise<number> {
      const messages: Message[] = [
        { role: 'system', content: CORRECTNESS_PROMPT },
        {
          role: 'user',
          content: `Question: ${question}\n\nReference answer: ${reference}\n\nResponse: ${answer}`,
        },
      ];
      const result = await llmProvider.generate(messages, generateOptsFrom(opts));
      const score = parseScore1to5(result.text);
      if (score === null) {
        // Nunca devolver 0 nem NaN: uma nota inventada entra silenciosamente na média e
        // corrompe o agregado sem deixar rastro. Falhar alto é o contrato (Regra 8).
        throw new GraderError(
          `ungradeable correctness reply: ${result.text.slice(0, 80)}`,
        );
      }
      return score;
    },
  };
}
