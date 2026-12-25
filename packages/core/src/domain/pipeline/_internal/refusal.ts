/**
 * What a question gets when the documents have no answer to it.
 *
 * The model always replies with `REFUSAL_ANSWER`, in English: it is a signal, and the scores of the
 * prompt were measured with it. The reader gets the sentence below, in the language of the question.
 */
import { REFUSAL_ANSWER } from './prompt.js';

type Language = 'en' | 'pt' | 'es';

const SENTENCE: Readonly<Record<Language, string>> = {
  en: REFUSAL_ANSWER,
  pt: 'Não consigo responder com base nos documentos.',
  es: 'No puedo responder con base en los documentos.',
};

/** Words that make the grammar of each language. Those that Portuguese and Spanish share count for both. */
const WORDS: Readonly<Record<Language, ReadonlySet<string>>> = {
  en: new Set(
    'the of to in is are was were be do does did can could will would should may must have has had how what when where which who whom why i you we they he she it my your our their an and or for with from on at by if not this that these those there any many much long after before'.split(' '),
  ),
  pt: new Set(
    'de que para se como por me la meu minha meus minhas seu sua seus suas nosso nossa o os as um uma uns umas do da dos das no na nos nas ao aos pelo pela em com sem ou e é eu ele ela você vocês nós não nao são foi ser ter tem tenho temos posso pode podem devo deve qual quais quanto quanta quantos quantas quando quem onde até isso este esta esse essa há já mais muito depois antes'.split(' '),
  ),
  es: new Set(
    'de que para se como por me la mi mis tu tus su sus nuestro nuestra el los las un una unos unas del al en con sin o y es yo él ella usted ustedes no son fue ser tener tiene tengo tenemos puedo puede pueden debo debe cuál cual cuáles cuánto cuánta cuántos cuántas cuanto cuanta cuantos cuantas cuándo cuando quién quien dónde donde qué cómo hasta eso este esta ese esa hay ya más mas mucho después despues antes'.split(' '),
  ),
};

/** Spellings that one of the two languages has and the other does not. */
const SPELLING: Readonly<Record<Exclude<Language, 'en'>, RegExp>> = {
  pt: /[ãõâêôç]|ções|ção/u,
  es: /[ñ¿¡]|ción\b|ciones\b/u,
};

/** The language of a question, from its small words and its spelling. English when nothing tells. */
export function questionLanguage(question: string): Language {
  const text = question.normalize('NFC').toLowerCase();
  const score: Record<Language, number> = { en: 0, pt: 0, es: 0 };
  for (const word of text.match(/\p{L}+/gu) ?? []) {
    for (const language of ['en', 'pt', 'es'] as const) if (WORDS[language].has(word)) score[language] += 1;
  }
  for (const language of ['pt', 'es'] as const) if (SPELLING[language].test(text)) score[language] += 2;

  if (score.pt > score.en && score.pt >= score.es) return 'pt';
  return score.es > score.en ? 'es' : 'en';
}

export const refusalFor = (question: string): string => SENTENCE[questionLanguage(question)];

const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}]+/gu, ' ').trim();
const SIGNAL = letters(REFUSAL_ANSWER);

/**
 * Whether the model refused: the reply is the signal, or explains itself and ends with it. In 4,188
 * measured replies, 69 explained first, and none of them had the right answer. Words after the
 * signal make it an answer.
 */
export const isRefusal = (reply: string): boolean => ` ${letters(reply)}`.endsWith(` ${SIGNAL}`);

/** Whether a reply that is still arriving can end as a refusal, so that nothing of it is shown yet. */
export const mayBeRefusal = (start: string): boolean => SIGNAL.startsWith(letters(start));
