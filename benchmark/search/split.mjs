// Splits the files of a set in passages, as the worker does, so that two versions search the same ones.
//   npx tsx benchmark/search/split.mjs <folder of the files> > passages.jsonl
// One line for each document: its file name and its passages, each with its text and the sections above it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createRecursiveCharacterChunker, createTiktokenTokenizer } from '../../packages/core/src/domain/chunkers/index.ts';
import { createTxtLoader, createUnpdfLoader } from '../../packages/core/src/domain/loaders/index.ts';
import { sectionOf } from '../../packages/core/src/domain/pipeline/_internal/outline.ts';
import { chunkStage, parseStage } from '../../packages/core/src/domain/pipeline/index.ts';

const [folder] = process.argv.slice(2);
const chunker = createRecursiveCharacterChunker({ tokenizer: createTiktokenTokenizer() });
const loaders = { pdf: createUnpdfLoader(), text: createTxtLoader() };

for (const name of readdirSync(folder).sort()) {
  const loader = name.endsWith('.pdf') ? loaders.pdf : loaders.text;
  const parsed = await parseStage({ loader }, { source: readFileSync(join(folder, name)), sourceUri: name });
  const { fragments } = await chunkStage({ chunker }, parsed, name);
  // The product keeps a space in the place of a null character, which PostgreSQL does not take.
  const passages = fragments.map(({ text, meta }) => ({ text: text.replaceAll('\0', ' '), section: sectionOf(meta.headingPath) ?? null }));
  if (!process.stdout.write(`${JSON.stringify({ name, passages })}\n`)) await new Promise((done) => process.stdout.once('drain', done));
}
