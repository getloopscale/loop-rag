// The service with 50,000 customers (#426), in steps so that a backup fits between them:
//   seed          50,000 workspaces, 5 million pages and 15 million passages, written in the database;
//   load          reads, lists, saves and searches of many customers while one abuses the service;
//   search        what the search of two customers finds, next to an exact search;
//   fingerprint   the count of the rows of each table and a hash of them, to compare with a restored backup.
// CAPACITY_SCALE below 1 only tries the script out: it proves nothing about 50,000 customers.
import { performance } from 'node:perf_hooks';

import { indexLargeWorkspaces } from '/app/packages/api/src/server/queue/vector-index.ts';
import pg from '/app/packages/api/node_modules/pg/lib/index.js';

import { compareWithExact, QUESTIONS, TOP } from './compare-with-exact.mts';
import { createPoints, point } from './points.mts';

const env = process.env as Record<string, string>;
const SCALE = Number(env.CAPACITY_SCALE);
const CONNECTIONS = Number(env.CAPACITY_CONNECTIONS);
const PASSAGES = 3;
/** A few large customers and many small ones: 50,000 workspaces and 5 million pages. */
const SIZES = [
  { workspaces: 10, pages: 20_000 },
  { workspaces: 100, pages: 3_500 },
  { workspaces: 390, pages: 2_000 },
  { workspaces: 9_500, pages: 200 },
  { workspaces: 40_000, pages: 48 },
].map(({ workspaces, pages }) => ({
  workspaces: Math.max(1, Math.round(workspaces * SCALE)),
  // Under 1% the customers are smaller too.
  pages: Math.max(1, Math.round(pages * Math.min(1, SCALE * 100))),
}));

const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: CONNECTIONS });
const seconds = (since: number): string => `${Math.round((performance.now() - since) / 1000)} s`;

/** Common words are in most pages and rare ones in few, as in a language. */
function madeUpText(characters: number): string {
  const words: string[] = [];
  for (let length = 0; length < characters; ) {
    const word = `w${Math.floor(5_000 ** Math.random()).toString(36)}`;
    words.push(word);
    length += word.length + 1;
  }
  return words.join(' ');
}

async function seed(): Promise<void> {
  const since = performance.now();
  await createPoints(pool);
  await pool.query('CREATE TABLE load_texts (id int PRIMARY KEY, passages text[] NOT NULL)');
  for (let id = 0; id < 2_000; id += 1) {
    await pool.query('INSERT INTO load_texts VALUES ($1, $2)', [id, Array.from({ length: PASSAGES }, () => madeUpText(1_300))]);
  }
  await pool.query('CREATE TABLE load_workspaces (id text PRIMARY KEY, pages int NOT NULL, first_page bigint NOT NULL)');
  let workspaces = 0;
  let pages = 0;
  for (const size of SIZES) {
    await pool.query(
      `INSERT INTO load_workspaces SELECT 'ws_' || lpad(($1::int + g)::text, 6, '0'), $2::int, $3::bigint + g::bigint * $2::int FROM generate_series(0, $4::int - 1) g`,
      [workspaces, size.pages, pages, size.workspaces],
    );
    workspaces += size.workspaces;
    pages += size.workspaces * size.pages;
  }
  await pool.query('CREATE INDEX ON load_workspaces (first_page)');
  await pool.query('INSERT INTO workspaces (id, name) SELECT id, id FROM load_workspaces');
  await pool.query(`INSERT INTO collections (id, workspace_id, name) SELECT 'col_' || id, id, 'Handbook' FROM load_workspaces`);

  const BATCH = 2_000;
  let next = 0;
  const writer = async (): Promise<void> => {
    while (next < pages) {
      const from = next;
      next += BATCH;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `CREATE TEMP TABLE batch ON COMMIT DROP AS
           SELECT 'doc_' || lpad(n::text, 24, '0') AS id, w.id AS workspace_id, 'col_' || w.id AS collection_id, n,
                  (SELECT passages FROM load_texts WHERE id = n % 2000) AS passages
             FROM load_workspaces w
             CROSS JOIN LATERAL generate_series(greatest(w.first_page, $1::bigint), least(w.first_page + w.pages, $2::bigint) - 1) n
            WHERE w.first_page < $2 AND w.first_page + w.pages > $1`,
          [from, Math.min(from + BATCH, pages)],
        );
        await client.query(
          `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, chunk_count, created_at, updated_at)
           SELECT id, workspace_id, collection_id, 'ready', 'Page ' || n, 'wiki', ${String(PASSAGES)}, at, at
             FROM batch, LATERAL (SELECT now() - (n % 31536000) * interval '1 second' AS at) t`,
        );
        await client.query(
          `INSERT INTO document_contents (workspace_id, document_id, version, content, name, links)
           SELECT workspace_id, id, 1, 'Page ' || n || E'\\n\\n' || array_to_string(passages, E'\\n\\n'), 'Page ' || n, '[]' FROM batch`,
        );
        await client.query(
          `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text)
           SELECT 'chk_' || lpad((n * ${String(PASSAGES)} + i - 1)::text, 24, '0'), id, collection_id, workspace_id, i - 1, passages[i]
             FROM batch, generate_series(1, ${String(PASSAGES)}) i`,
        );
        await client.query(
          `INSERT INTO passage_vectors (workspace_id, collection_id, document_id, chunk_id, provider, model, vector)
           SELECT workspace_id, collection_id, id, 'chk_' || lpad((n * ${String(PASSAGES)} + i - 1)::text, 24, '0'), 'openai', $1,
                  ${point(`(n * ${String(PASSAGES)} + i - 1)`)}
             FROM batch, generate_series(1, ${String(PASSAGES)}) i`,
          [env.EMBEDDING_MODEL],
        );
        await client.query('COMMIT');
      } catch (error) {
        client.release(error as Error);
        throw error;
      }
      client.release();
      if ((from / BATCH) % 100 === 0) console.log(`${from} of ${pages} pages, ${seconds(since)}`);
    }
  };
  await Promise.all(Array.from({ length: CONNECTIONS }, writer));
  console.log(`${workspaces} workspaces and ${pages} pages, ${seconds(since)}`);
  console.log(`${await indexLargeWorkspaces(pool)} passages in the vector index, ${seconds(since)}`);
  await pool.query('VACUUM ANALYZE');
  const { rows } = await pool.query<{ size: string }>('SELECT pg_size_pretty(pg_database_size(current_database())) AS size');
  console.log(`the database takes ${rows[0]!.size}, ${seconds(since)}`);
}

/** What the time of an operation may be at p95, in milliseconds. */
const LIMITS = { open: 100, list: 200, save: 300, search: 300 };
type Operation = keyof typeof LIMITS;

async function load(): Promise<void> {
  const minutes = Number(env.CAPACITY_MINUTES);
  const perSecond = Number(env.CAPACITY_REQUESTS_PER_SECOND);
  const abusePerSecond = Number(env.CAPACITY_ABUSE_PER_SECOND);
  const modelLatency = Number(env.MODEL_PROVIDER_LATENCY_MS);

  const request = (token: string, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${env.LOOPRAG_URL}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(30_000),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const mint = async (token: string, workspace: string, scopes: string[]): Promise<string> => {
    const response = await request(token, 'POST', '/v1/admin/keys', { name: 'load', workspace_id: workspace, scopes });
    if (response.status !== 201) throw new Error(`no key for ${workspace}: ${response.status} ${await response.text()}`);
    return ((await response.json()) as { raw_key: string }).raw_key;
  };
  // The keys of the service are limited to 300 requests a minute, the one that makes the others too.
  const admins: string[] = [await mint(env.LOOPRAG_ADMIN_BOOTSTRAP_TOKEN!, 'ws_admin', ['rag:platform-admin'])];
  const { rows: all } = await pool.query<{ id: string; pages: number; first_page: string }>('SELECT * FROM load_workspaces ORDER BY id');
  const abuser = all[0]!;
  // Every size is there in its proportion, and 5% of the customers are using the service.
  const active = all.slice(1).filter((_, i) => i % 20 === 0 || i < 8);
  while (admins.length < Math.ceil(active.length / 250) + 1) admins.push(await mint(admins[0]!, 'ws_admin', ['rag:platform-admin']));
  const tokens: string[] = [];
  for (const [i, { id }] of active.entries()) tokens.push(await mint(admins[1 + Math.floor(i / 250)]!, id, ['rag:read', 'rag:write']));
  const abuserToken = await mint(admins[0]!, abuser.id, ['rag:read', 'rag:write']);
  console.log(`${active.length} active customers, ${perSecond} requests per second, and ${abusePerSecond} from one more`);

  const times: Record<Operation, number[]> = { open: [], list: [], save: [], search: [] };
  const errors: string[] = [];
  const abuse = new Map<number, number>();
  const pending = new Set<Promise<void>>();
  const pageOf = ({ pages, first_page }: { pages: number; first_page: string }): string =>
    `doc_${String(Number(first_page) + Math.floor(Math.random() * pages)).padStart(24, '0')}`;
  const send = (operation: Operation, workspace: (typeof all)[number], token: string): Promise<Response> => {
    switch (operation) {
      case 'open':
        return request(token, 'GET', `/v1/wiki/pages/${pageOf(workspace)}`);
      case 'list':
        return request(token, 'GET', `/v1/wiki/pages?collection_id=col_${workspace.id}&limit=20`);
      case 'save':
        return request(token, 'PUT', `/v1/wiki/pages/${pageOf(workspace)}`, { content: madeUpText(3_900) });
      case 'search':
        return request(token, 'POST', '/v1/retrievals', {
          collection_id: `col_${workspace.id}`, query: madeUpText(40), strategy: 'hybrid', top_k: 10,
        });
    }
  };
  const OPERATIONS: Operation[] = [...Array<Operation>(12).fill('open'), 'list', 'list', 'list', 'list', 'save', 'save', 'search', 'search'];
  const any = <T>(values: readonly T[]): T => values[Math.floor(Math.random() * values.length)]!;

  /** Sends at a steady rate, whatever the time of the answers. */
  const flow = async (rate: number, sendOne: () => Promise<void>): Promise<void> => {
    const since = performance.now();
    for (let i = 0; i < rate * minutes * 60; i += 1) {
      const wait = since + (i * 1000) / rate - performance.now();
      if (wait > 1) await new Promise((resolve) => setTimeout(resolve, wait));
      const one = sendOne().finally(() => pending.delete(one));
      pending.add(one);
    }
  };
  await Promise.all([
    flow(perSecond, async () => {
      const i = Math.floor(Math.random() * active.length);
      const operation = any(OPERATIONS);
      const since = performance.now();
      try {
        const response = await send(operation, active[i]!, tokens[i]!);
        const text = await response.text();
        times[operation].push(performance.now() - since);
        if (!response.ok) errors.push(`${operation}: ${response.status} ${text.slice(0, 200)}`);
      } catch (error) {
        errors.push(`${operation}: ${String(error)}`);
      }
    }),
    flow(abusePerSecond, async () => {
      const status = await send(any(OPERATIONS), abuser, abuserToken).then(
        async (response) => (await response.arrayBuffer(), response.status),
        () => 0,
      );
      abuse.set(status, (abuse.get(status) ?? 0) + 1);
    }),
  ]);
  await Promise.all(pending);

  let failed = 0;
  const check = (name: string, ok: boolean, detail: string): void => {
    console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}: ${detail}`);
    if (!ok) failed += 1;
  };
  const percentile = (values: number[], p: number): number => [...values].sort((a, b) => a - b)[Math.ceil((values.length * p) / 100) - 1] ?? NaN;
  for (const operation of Object.keys(LIMITS) as Operation[]) {
    const own = operation === 'search' ? modelLatency : 0;
    const p = (rank: number): number => percentile(times[operation], rank) - own;
    check(`${operation} in ${LIMITS[operation]} ms (p95)`, p(95) <= LIMITS[operation],
      `p50 ${p(50).toFixed(0)}, p95 ${p(95).toFixed(0)}, p99 ${p(99).toFixed(0)} ms in ${times[operation].length} requests`);
  }
  const sent = Object.values(times).reduce((sum, { length }) => sum + length, 0);
  check('fewer than 0.1% of errors', errors.length < sent / 1000, `${errors.length} of ${sent} ${errors[0] ?? ''}`);
  console.log(`the abuser received ${[...abuse].map(([status, count]) => `${count} answers ${status}`).join(', ')}`);
  if (failed > 0) process.exitCode = 1;
}

/** The largest customer, and one with more than 10,000 passages that is a small part of the base. */
async function search(): Promise<void> {
  const { rows: sizes } = await pool.query<{ id: string; pages: number; total: string }>(
    `SELECT DISTINCT ON (pages) id, pages, (SELECT sum(pages) FROM load_workspaces) AS total FROM load_workspaces ORDER BY pages DESC, id LIMIT 2`,
  );
  for (const { id, pages, total } of sizes) {
    const { recall, asked, p50, p95 } = await compareWithExact(pool, {
      workspace: id, collection: `col_${id}`, provider: 'openai', model: env.EMBEDDING_MODEL!,
    });
    const ok = asked === QUESTIONS * TOP && recall >= 0.95 && p95 <= LIMITS.search;
    console.log(
      `${ok ? 'ok    ' : 'FAILED'} the search of a customer with ${pages * PASSAGES} passages, ${((100 * pages) / Number(total)).toFixed(3)}% of the base: ` +
        `${(100 * recall).toFixed(1)}% of ${asked} exact results, p50 ${p50.toFixed(0)}, p95 ${p95.toFixed(0)} ms`,
    );
    if (!ok) process.exitCode = 1;
  }
}

/** Each row as a text that has all of it. The columns that the database computes are left out. */
const ROWS: Record<string, string> = {
  workspaces: 't::text',
  collections: 't::text',
  documents: 't::text',
  document_contents: `ROW(t.workspace_id, t.document_id, t.version, t.name, t.links, t.created_at)::text || sha256(convert_to(t.content, 'UTF8'))::text`,
  chunks: 'ROW(t.id, t.document_id, t.workspace_id, t.index, t.metadata)::text || md5(t.text)',
  passage_vectors: 'ROW(t.workspace_id, t.document_id, t.chunk_id, t.model, t.in_index)::text || md5(halfvec_send(t.vector))',
  workspace_usage: 't::text',
  api_keys: 't::text',
};

async function fingerprint(): Promise<void> {
  for (const [table, row] of Object.entries(ROWS)) {
    const { rows } = await pool.query<{ count: string; hash: string }>(
      `SELECT count(*), coalesce(sum(hashtextextended(${row}, 0)::numeric), 0) AS hash FROM ${table} t`,
    );
    console.log(`${table} ${rows[0]!.count} ${rows[0]!.hash}`);
  }
}

const steps: Record<string, () => Promise<void>> = { seed, load, search, fingerprint };
const step = steps[process.argv[2] ?? ''];
if (step === undefined) throw new Error('say what to do: seed, load, search or fingerprint');
await step();
await pool.end();
