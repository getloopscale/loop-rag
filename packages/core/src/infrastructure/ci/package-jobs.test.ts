// package_jobs.py decides which packages the publish gate may leave out. A wrong "already checked"
// ships an image nobody tested, so these tests start from a valid proof and break one condition at
// a time: each of them has to bring every package back. The API is a local HTTP server.
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const SCRIPT = join(ROOT, '.github/scripts/package_jobs.py');
const REPO = 'acme/rag';
const MERGE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const TREE = 'c'.repeat(40);

interface Job {
  name: string;
  packages: string;
  static: boolean;
  tests: boolean;
}
interface Result {
  status: number;
  stderr: string;
  jobs: Job[];
  any: string | undefined;
  proof: string | undefined;
}

const EVERY_PACKAGE = readdirSync(join(ROOT, 'packages'))
  .map((dir) => join(ROOT, 'packages', dir, 'package.json'))
  .filter((path) => existsSync(path))
  .map((path) => (JSON.parse(readFileSync(path, 'utf8')) as { name: string }).name)
  .sort();

function script(args: string[], env: Record<string, string> = {}): Promise<Result> {
  return new Promise((done) => {
    execFile(SCRIPT, args, { env: { PATH: process.env['PATH'] ?? '', ...env } }, (error, stdout, stderr) => {
      const out = Object.fromEntries(
        stdout.trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      ) as Record<string, string | undefined>;
      done({
        status: typeof error?.code === 'number' ? error.code : 0,
        stderr,
        jobs: JSON.parse(out['jobs'] ?? '[]') as Job[],
        any: out['any'],
        proof: out['proof'],
      });
    });
  });
}

const packagesWhere = (jobs: Job[], wanted: (job: Job) => boolean): string[] =>
  jobs.filter(wanted).flatMap((job) => job.packages.split(' ')).sort();

function expectChecked({ jobs, any }: Result, names: string[]): void {
  expect(packagesWhere(jobs, (job) => job.static)).toEqual(names);
  expect(packagesWhere(jobs, (job) => job.tests)).toEqual(names);
  expect(any).toBe(names.length > 0 ? 'true' : 'false');
}

describe('pull-request: the packages of the change and the name of the proof', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'package-jobs-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const select = (entries: { name: string; path: string }[]) => {
    const path = join(dir, 'selected.json');
    writeFileSync(path, JSON.stringify(entries));
    return script(['pull-request', path], { TREE });
  };

  test('checks the selected packages and names them in the proof', async () => {
    const result = await select([
      { name: 'looprag-mcp', path: join(ROOT, 'packages/mcp') },
      { name: 'looprag-api', path: join(ROOT, 'packages/api') },
    ]);
    expectChecked(result, ['looprag-api', 'looprag-mcp']);
    expect(result.proof).toBe(`checked-${TREE}-looprag-api+looprag-mcp`);
  });

  test('checks every package when the change reaches the workspace root', async () => {
    const result = await select([{ name: 'looprag-monorepo', path: ROOT }]);
    expectChecked(result, EVERY_PACKAGE);
    expect(result.proof).toBe(`checked-${TREE}-${EVERY_PACKAGE.join('+')}`);
  });

  test('checks nothing when no package is selected', async () => {
    expectChecked(await select([]), []);
  });
});

describe('publish: every package, minus what the merged pull request checked', () => {
  let server: Server;
  let commit: { tree: { sha: string }; parents: { sha: string }[] };
  let run: Record<string, unknown>;
  let artifact: { name: string; expired: boolean };
  let env: Record<string, string>;
  let failing: string | undefined;

  beforeEach(async () => {
    commit = { tree: { sha: TREE }, parents: [{ sha: 'd'.repeat(40) }, { sha: HEAD }] };
    run = {
      id: 7,
      path: '.github/workflows/pr.yml',
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      head_sha: HEAD,
      head_repository: { full_name: REPO },
    };
    artifact = { name: `checked-${TREE}-${EVERY_PACKAGE.join('+')}`, expired: false };
    failing = undefined;
    server = createServer((request, response) => {
      const path = (request.url ?? '').replace(`/repos/${REPO}/`, '').split('?')[0] ?? '';
      const bodies: Record<string, unknown> = {
        [`git/commits/${MERGE}`]: commit,
        // Answers whatever head is asked, so the script's own comparison is what is tested.
        'actions/runs': { workflow_runs: [run] },
        'actions/runs/7/artifacts': { artifacts: [artifact] },
      };
      const body = path === failing ? undefined : bodies[path];
      response.writeHead(body ? 200 : 500, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body ?? {}));
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    env = {
      GITHUB_API_URL: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      GITHUB_REPOSITORY: REPO,
      GITHUB_SHA: MERGE,
      GITHUB_REF: 'refs/heads/develop',
      GITHUB_EVENT_NAME: 'push',
      GITHUB_TOKEN: 'test-token',
      PROOF_ATTEMPTS: '1',
    };
  });

  afterEach(async () => {
    await new Promise((closed) => server.close(closed));
  });

  test('leaves nothing to check when the pull request checked every package on this tree', async () => {
    expectChecked(await script(['publish'], env), []);
  });

  test('accepts the name that the pull-request command writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'package-jobs-'));
    const selected = join(dir, 'selected.json');
    writeFileSync(selected, JSON.stringify([{ name: 'looprag-monorepo', path: ROOT }]));
    artifact.name = (await script(['pull-request', selected], { TREE })).proof ?? '';
    rmSync(dir, { recursive: true, force: true });
    expectChecked(await script(['publish'], env), []);
  });

  test('checks the packages the pull request did not reach', async () => {
    artifact.name = `checked-${TREE}-looprag+looprag-api+looprag-mcp`;
    expectChecked(
      await script(['publish'], env),
      EVERY_PACKAGE.filter((name) => !['looprag', 'looprag-api', 'looprag-mcp'].includes(name)),
    );
  });

  test.each<[string, () => void]>([
    ['the merged tree differs from the checked one', () => (commit.tree.sha = 'e'.repeat(40))],
    ['there is no proof', () => (artifact.name = 'playwright-report')],
    ['the proof expired', () => (artifact.expired = true)],
    ['the run came from a fork', () => (run['head_repository'] = { full_name: 'someone/rag' })],
    ['the fork was deleted', () => (run['head_repository'] = null)],
    ['the run had no pull request', () => (run['event'] = 'push')],
    ['the run is of another workflow', () => (run['path'] = '.github/workflows/other.yml')],
    ['the run checked another head', () => (run['head_sha'] = 'f'.repeat(40))],
    ['the run failed', () => (run['conclusion'] = 'failure')],
    ['the run did not finish', () => (run['status'] = 'in_progress')],
    ['the commit is not a merge', () => commit.parents.pop()],
    ['the push is a tag', () => (env['GITHUB_REF'] = 'refs/tags/v1.0.0')],
    ['publish was dispatched by hand', () => (env['GITHUB_EVENT_NAME'] = 'workflow_dispatch')],
    ['the commit cannot be read', () => (failing = `git/commits/${MERGE}`)],
    ['the runs cannot be read', () => (failing = 'actions/runs')],
    ['the artifacts cannot be read', () => (failing = 'actions/runs/7/artifacts')],
    ['the token is missing', () => delete env['GITHUB_TOKEN']],
  ])('checks every package when %s', async (_reason, breakIt) => {
    breakIt();
    const result = await script(['publish'], env);
    expect(result.status).toBe(0);
    expectChecked(result, EVERY_PACKAGE);
  });
});

test('an unknown command fails instead of printing an empty plan', async () => {
  expect((await script(['everything'])).status).toBe(2);
});
