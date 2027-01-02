// Stores the passages of a collection with the code of one version of LoopRag, and searches them by words with it.
//   npx tsx rank.mjs <packages/core of the version> <empty database> <passages.jsonl> <names.json> <questions.json>
// One line for each question: the document of each of the first 200 passages, best first, and the time of the search.
import { createReadStream, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [core, connectionString, passages, names, questions] = process.argv.slice(2);
const from = (path) => import(resolve(core, 'src', path));
const pg = createRequire(resolve(core, 'package.json'))('pg');
const { migrateSchema } = await from('infrastructure/db/migrator.ts');
const { createKeywordRetriever } = await from('domain/retrievers/index.ts');

const client = new pg.Client({ connectionString });
await client.connect();
const { applied } = await migrateSchema(client);
const scope = ['ws_many', 'col_aaaaaaaaaaaaaaaaaaaaaaaa'];
await client.query('INSERT INTO workspaces (id, name) VALUES ($1, $1)', [scope[0]]);
await client.query('INSERT INTO collections (id, name, workspace_id) VALUES ($2, $2, $1)', scope);

const wanted = new Set(JSON.parse(readFileSync(names, 'utf8')));
const id = (kind, number) => `${kind}_${String(number).padStart(24, '0')}`;
let documents = 0;
let stored = 0;
await client.query('BEGIN');
for await (const line of createInterface({ input: createReadStream(passages) })) {
  const { name, passages: of } = JSON.parse(line);
  if (!wanted.has(name)) continue;
  const document = id('doc', (documents += 1));
  await client.query(
    `INSERT INTO documents (id, collection_id, workspace_id, status, name, source_type) VALUES ($3, $2, $1, 'ready', $4, 'raw')`,
    [...scope, document, name],
  );
  await client.query(
    `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text, section_title)
     SELECT one->>'id', $3, $2, $1, (one->>'index')::int, one->>'text', one->>'section' FROM jsonb_array_elements($4::jsonb) AS one`,
    [...scope, document, JSON.stringify(of.map((one, index) => ({ ...one, index, id: id('chk', (stored += 1)) })))],
  );
}
await client.query('COMMIT');
if (documents !== wanted.size) throw new Error(`${documents} of ${wanted.size} documents were stored`);
await client.query('VACUUM ANALYZE chunks, documents');
await client.end();
console.error(`${applied.at(-1)}: ${documents} documents, ${stored} passages`);

const pool = new pg.Pool({ connectionString });
const retriever = createKeywordRetriever({ pool });
const asked = JSON.parse(readFileSync(questions, 'utf8'));
const search = async ({ text }) => {
  const started = performance.now();
  const found = await retriever.retrieve({ query: text, top_k: 200, strategy: 'keyword', workspaceId: scope[0] });
  return { found, milliseconds: performance.now() - started };
};
// The first questions read the disk, and their times are not the ones of a server that is running.
for (const one of asked.slice(0, 50)) await search(one);
for (const one of asked) {
  const { found, milliseconds } = await search(one);
  const of = found.map((passage) => passage.document_name.replace(/\.(?:md|pdf|txt)$/u, ''));
  console.log(JSON.stringify({ id: one.id, documents: of, milliseconds }));
}
await pool.end();
