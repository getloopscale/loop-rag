/**
 * v9-M1 T3.1 — the three boot states, proved against a REAL spawned process.
 *
 * Nothing else in the suite proves the composition: the unit tests cover a pure
 * function, the T1.3 assertions cover source ordering, and the contract tests cover an
 * in-process app. Only a spawned child proves that the guard runs at boot, that the exit
 * code reaches the OS, and that the refusal record reaches STDOUT rather than the stderr
 * container platforms discard — which is the specific claim EST-1 / SIS-2 made.
 *
 * LANE GATING (EC-13): cases (a) and (b) are the milestone's headline proof and need no
 * database by construction, so they live in a plain `describe` and RUN on a DB-less
 * machine. Only the persistent cases are wrapped in `describeIntegration`.
 *
 * PRIOR ART (EC-17): tests/integration/worker-drain.integration.test.ts:22-25 explicitly
 * declines to spawn and signal a subprocess. That reasoning is right FOR THE WORKER,
 * whose drain contract is observable through an injection seam. It does not transfer
 * here: "the exit code reaches the OS" and "the record reaches stdout" have no in-process
 * observable. The flakiness it avoided is mitigated explicitly — PORT=0, bounded
 * deadlines, afterEach kill, and process.exitCode instead of an eager exit.
 *
 * EC-19: the persistent cases bootstrap the pg-boss schema against the same database
 * other integration files TRUNCATE. That is safe only because
 * vitest.integration.config.ts sets `fileParallelism: false`.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import pg from 'pg';
import PgBoss from 'pg-boss';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ensureQueues } from '../../src/server/queue/queue.js';
import { MISSING_PG_URI_MESSAGE } from '../../src/server/shared/env-guard.js';
import { describeIntegration, requireDbUrl } from './_helpers/env.js';

// EC-14: absolute, and spawned the way the shipped container spawns it — the boot block
// is gated on `import.meta.url === file://${argv[1]}`, which is sensitive to how the
// entry path is spelled. A mismatch would boot NOTHING and exit 0.
const SERVER_ENTRY = fileURLToPath(new URL('../../src/server.ts', import.meta.url));

/** Measured 2026-07-26: a refusing boot takes ~3.5s, all of it module loading. */
const BOOT_DEADLINE_MS = 30_000;
/**
 * EC-6: a prova de que "nao tentou conectar" e ESTRUTURAL, nao de relogio. E a razao esta medida.
 *
 * A versao original comparava o tempo de recusa contra um teto absoluto de 7s, calibrado sobre um
 * baseline de ~3.5s de carga de modulo. O baseline cresceu, o teste ficou VERMELHO na arvore, e eu
 * tentei consertar tornando o teto RELATIVO a um baseline medido na mesma execucao. Nao resolveu, e o
 * numero explica por que:
 *
 *     baseline medido = 11587ms   recusa medida = 16411ms   (MESMO caminho de codigo, lane cheia)
 *
 * A variancia entre duas execucoes identicas foi de ~4.8s — praticamente o mesmo tamanho do sinal que
 * o teto existe para detectar (os 5s de `connectionTimeoutMillis`). Quando o ruido tem a magnitude do
 * sinal, nenhuma margem separa os dois: ajustar o numero seria ajustar RUIDO, e o teste voltaria a
 * mentir na proxima maquina ocupada — ora falso-vermelho, ora deixando passar um connect real.
 *
 * A propriedade continua sendo verificada, e melhor: por AUSENCIA DE VESTIGIO. Um Pool/queue
 * construido contra um host inalcancavel deixa erro de rede na saida e registro proprio no log. Isso e
 * observavel diretamente e nao depende de quao ocupada a maquina esta.
 *
 * O "nao trava" fica coberto pelo `testTimeout` do proprio teste.
 */
const PG_ERROR_SIGNATURE = /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|connection terminated/i;

interface ServerHandle {
  /** STDOUT only — the stream the durable log sink must use (ADR 0008 D3). */
  stdout(): string;
  /** STDERR only — asserted EMPTY for the refusal path. */
  stderr(): string;
  readonly child: ChildProcessWithoutNullStreams;
  /** Everything the child wrote, stdout and stderr, in arrival order. */
  output(): string;
  /** EC-4: stdout mixes JSON records with plain console.log lines — parse defensively. */
  records(): Record<string, unknown>[];
  exit(): Promise<number>;
}

const children: ChildProcessWithoutNullStreams[] = [];

/** The child env is built EXPLICITLY — spreading process.env is the likeliest false green. */
function spawnServer(env: Record<string, string>): ServerHandle {
  const child = spawn(process.execPath, ['--import', 'tsx', SERVER_ENTRY], {
    env: { PATH: process.env['PATH'] ?? '', NODE_ENV: 'test', PORT: '0', ...env },
  });
  children.push(child);

  // Two buffers, not one. Merging them made this file's own headline claim —
  // "the refusal record reaches STDOUT rather than the stderr container platforms
  // discard" — UNPROVABLE: swap the logger's sink to console.error and every
  // assertion still passed (review M-2). A test that cannot fail on the thing it
  // exists to assert is not evidence.
  let stdoutBuf = '';
  let stderrBuf = '';
  child.stdout.on('data', (chunk: Buffer) => (stdoutBuf += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (stderrBuf += chunk.toString()));

  return {
    child,
    output: () => stdoutBuf + stderrBuf,
    stdout: () => stdoutBuf,
    stderr: () => stderrBuf,
    records: () =>
      stdoutBuf.split('\n').flatMap((line) => {
        try {
          const parsed: unknown = JSON.parse(line);
          return parsed !== null && typeof parsed === 'object'
            ? [parsed as Record<string, unknown>]
            : [];
        } catch {
          return [];
        }
      }),
    exit: () =>
      new Promise<number>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('child did not exit within the deadline')),
          BOOT_DEADLINE_MS,
        );
        child.once('close', (code) => {
          clearTimeout(timer);
          resolve(code ?? -1);
        });
      }),
  };
}

/**
 * EC-14: resolve only once the child ANNOUNCES it is listening, so an entrypoint-guard
 * mismatch fails as "never entered the boot path" instead of as a port timeout.
 */
async function waitForListening(handle: ServerHandle): Promise<number> {
  const deadline = Date.now() + BOOT_DEADLINE_MS;
  while (Date.now() < deadline) {
    const match = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(handle.output());
    if (match?.[1] !== undefined) return Number(match[1]);
    if (handle.child.exitCode !== null) {
      throw new Error(`child exited (${handle.child.exitCode}) before listening:\n${handle.output()}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`child never announced a listening port:\n${handle.output()}`);
}

async function getJson(port: number, path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: res.status, body: await res.json() };
}

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});

describe('boot guard — states that need no database (EC-13: NOT gated)', () => {
  it('refuses to boot without LOOPKNOWLEDGE_PG_URI and exits 1 with the typed message', async () => {
    const server = spawnServer({});

    const code = await server.exit();

    expect(code).toBe(1);
    const refusal = server
      .records()
      .find((r) => r['level'] === 'error' && r['msg'] === MISSING_PG_URI_MESSAGE);
    expect(refusal).toBeDefined();
    expect(refusal?.['variable']).toBe('LOOPKNOWLEDGE_PG_URI');

    // EC-6 por AUSENCIA DE VESTIGIO — o guard disparou antes de qualquer cliente existir.
    //
    // Um Pool/queue apontado a um host inalcancavel deixa DOIS rastros: o erro de rede na saida e um
    // registro de log proprio. Verificar os dois e estritamente mais forte que cronometrar, e nao
    // depende da carga da maquina (ver a nota em PG_ERROR_SIGNATURE).
    expect(server.output()).not.toMatch(PG_ERROR_SIGNATURE);

    // E a recusa foi o UNICO erro: qualquer registro adicional significaria que algo mais correu
    // antes do guard — que e exatamente o que EC-6 proibe.
    const errors = server.records().filter((r) => r['level'] === 'error');
    expect(
      errors.map((r) => String(r['msg'])),
      'a recusa deve ser o unico erro; outro registro indica trabalho ANTES do guard',
    ).toEqual([MISSING_PG_URI_MESSAGE]);
  }, 45_000);

  it('boots with the opt-in: liveness 200, readiness 503 db:ephemeral, banner emitted', async () => {
    const server = spawnServer({ LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: 'true' });

    const port = await waitForListening(server); // EC-14 — asserted BEFORE any HTTP call

    expect(await getJson(port, '/v1/healthz')).toEqual({ status: 200, body: { status: 'ok' } });
    expect(await getJson(port, '/v1/healthz/ready')).toEqual({
      status: 503,
      body: { status: 'not_ready', checks: { db: 'ephemeral' } },
    });
    const banner = server
      .records()
      .find((r) => r['level'] === 'warn' && r['mode'] === 'ephemeral');
    expect(banner).toBeDefined();
  }, 45_000);

  it('drains and exits 0 on SIGTERM in ephemeral mode (EC-8)', async () => {
    // In ephemeral mode the drainables array holds ONLY server.close — a restructure
    // that assumed at least one queue/pool drainable would hang here and nowhere else.
    const server = spawnServer({ LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: 'true' });
    await waitForListening(server);

    server.child.kill('SIGTERM');

    expect(await server.exit()).toBe(0);
  }, 45_000);

  it('logs a stack and redacts the credential on a non-config boot failure (EC-15 + EC-12)', async () => {
    // Well-formed URI at a closed port: the guard PASSES and queue.start() throws, so the
    // failure lands in the fallback branch of the single top-level catch.
    const password = 'hunter2';
    const server = spawnServer({
      LOOPKNOWLEDGE_PG_URI: `postgresql://loopknowledge:${password}@127.0.0.1:59999/loopknowledge`,
    });

    expect(await server.exit()).toBe(1);
    const failure = server.records().find((r) => r['msg'] === 'boot failed');
    expect(failure).toBeDefined();
    expect(String(failure?.['stack'] ?? '')).not.toBe('');
    expect(server.output()).not.toContain(password);
  }, 45_000);

  it('writes the refusal to STDOUT and leaves STDERR empty (EC-1 + review M-2)', async () => {
    // The whole point of ADR 0008 D3: container platforms ingest stdout and discard
    // stderr, so a refusal written to stderr is a refusal nobody sees. Until the
    // harness split its buffers this assertion was impossible to make — swapping the
    // sink to console.error left every other test in this file green.
    const server = spawnServer({});

    expect(await server.exit()).toBe(1);
    expect(server.stdout()).toContain('LOOPKNOWLEDGE_PG_URI');
    expect(server.stderr()).toBe('');
  }, 45_000);
});

/**
 * loopscale#474: the server refuses a request role that row level security does not bind, so
 * the persistent boot runs as a contained role — the shape a deployment must have. The
 * role is provisioned here the way the migrate command grants `rag_app`: DML on the
 * public and pgboss schemas, nothing else. pg-boss's schema and queues are installed as
 * the owner first, because the contained role holds no DDL.
 */
const CONTAINED_ROLE = 'rag_boot_guard_contained';
const CONTAINED_PASSWORD = 'boot-guard-contained';

function containedUri(): string {
  const url = new URL(requireDbUrl());
  url.username = CONTAINED_ROLE;
  url.password = CONTAINED_PASSWORD;
  return url.toString();
}

async function provisionContainedRole(): Promise<void> {
  const boss = new PgBoss({ connectionString: requireDbUrl(), supervise: false, schedule: false });
  await boss.start();
  await ensureQueues(boss);
  await boss.stop({ graceful: false });

  const owner = new pg.Client({ connectionString: requireDbUrl() });
  await owner.connect();
  try {
    await dropContainedRole(owner);
    await owner.query(
      `CREATE ROLE ${CONTAINED_ROLE} LOGIN PASSWORD '${CONTAINED_PASSWORD}' NOSUPERUSER NOBYPASSRLS`,
    );
    for (const schema of ['public', 'pgboss']) {
      await owner.query(`GRANT USAGE ON SCHEMA ${schema} TO ${CONTAINED_ROLE}`);
      await owner.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${CONTAINED_ROLE}`,
      );
      await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${CONTAINED_ROLE}`);
    }
  } finally {
    await owner.end();
  }
}

async function dropContainedRole(owner: pg.Client): Promise<void> {
  const exists = await owner.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [CONTAINED_ROLE]);
  if (exists.rowCount === 0) return;
  await owner.query(`DROP OWNED BY ${CONTAINED_ROLE}`);
  await owner.query(`DROP ROLE ${CONTAINED_ROLE}`);
}

describeIntegration('boot guard — persistent mode (needs a real Postgres)', () => {
  beforeAll(provisionContainedRole, 120_000);

  afterAll(async () => {
    const owner = new pg.Client({ connectionString: requireDbUrl() });
    await owner.connect();
    try {
      await dropContainedRole(owner);
    } finally {
      await owner.end();
    }
  });

  it('refuses to boot as a superuser request role and exits 1 naming the role to use (loopscale#474)', async () => {
    const uri = requireDbUrl();
    const server = spawnServer({ LOOPKNOWLEDGE_PG_URI: uri });

    expect(await server.exit()).toBe(1);
    const refusal = server
      .records()
      .find((r) => r['level'] === 'error' && String(r['msg']).includes('superuser'));
    expect(refusal, server.output()).toBeDefined();
    expect(String(refusal?.['msg'])).toContain('rag_app');
    expect(server.output()).not.toMatch(/listening on/);
    const password = new URL(uri).password;
    if (password !== '') expect(server.output()).not.toContain(`:${password}@`);
  }, 90_000);

  it('boots with LOOPKNOWLEDGE_PG_URI: liveness 200, readiness 200 db:ok, SIGTERM exits 0', async () => {
    const uri = containedUri();
    const server = spawnServer({ LOOPKNOWLEDGE_PG_URI: uri });

    const port = await waitForListening(server); // EC-14

    expect(await getJson(port, '/v1/healthz')).toEqual({ status: 200, body: { status: 'ok' } });
    expect(await getJson(port, '/v1/healthz/ready')).toEqual({
      status: 200,
      body: { status: 'ready', checks: { db: 'ok' } },
    });

    // EC-12: the URI carries a password; no line of the child's output may echo it.
    const password = /:\/\/[^:]+:([^@]+)@/.exec(uri)?.[1];
    if (password !== undefined && password !== '') {
      expect(server.output()).not.toContain(password);
    }

    // Proves setupGracefulDrain survived the bootServer() restructure — the one place
    // that refactor would silently break the server.close → queue.stop → pool.end order.
    server.child.kill('SIGTERM');
    expect(await server.exit()).toBe(0);
  }, 90_000);

  it('lets the ephemeral opt-in win even when LOOPKNOWLEDGE_PG_URI is also set (EC-7)', async () => {
    // The developer's most likely real configuration: URI in .env, flag exported ad hoc.
    const server = spawnServer({
      LOOPKNOWLEDGE_PG_URI: requireDbUrl(),
      LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: 'true',
    });

    const port = await waitForListening(server);

    expect(await getJson(port, '/v1/healthz/ready')).toEqual({
      status: 503,
      body: { status: 'not_ready', checks: { db: 'ephemeral' } },
    });
  }, 90_000);
});
