import { mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { startWorkerHeartbeat, type WorkerHeartbeat } from './worker-heartbeat.js';

describe('startWorkerHeartbeat', () => {
  let directory: string;
  let file: string;
  let heartbeat: WorkerHeartbeat | undefined;
  let warn: Mock<(message: string) => void>;

  const start = (ping: () => Promise<unknown>): void => {
    heartbeat = startWorkerHeartbeat({ file, ping, warn, intervalMs: 5 });
  };
  const age = (): number => Date.now() - statSync(file).mtimeMs;
  const makeOld = (): void => {
    utimesSync(file, new Date(0), new Date(0));
  };

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'heartbeat-'));
    file = join(directory, 'alive');
    // A new one each time: a write of the test before can still fail, because its folder is gone.
    warn = vi.fn();
  });
  afterEach(async () => {
    heartbeat?.stop();
    // A beat that had already started can write the file while the folder is removed, and `maxRetries`
    // of `rmSync` does not try again on Node 22.
    await vi.waitFor(() => rmSync(directory, { recursive: true, force: true }));
  });

  it('keeps the file recent while the database answers', async () => {
    start(() => Promise.resolve());
    await vi.waitFor(() => expect(age()).toBeLessThan(1_000));
    makeOld();
    await vi.waitFor(() => expect(age()).toBeLessThan(1_000));
  });

  it('leaves the file to age while the database does not answer, and resumes after', async () => {
    let up = true;
    const ping = vi.fn(() => (up ? Promise.resolve() : Promise.reject(new Error('connection refused'))));
    start(ping);
    await vi.waitFor(() => expect(age()).toBeLessThan(1_000));

    up = false;
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    makeOld();
    const calls = ping.mock.calls.length;
    await vi.waitFor(() => expect(ping.mock.calls.length).toBeGreaterThan(calls + 3));
    expect(statSync(file).mtimeMs).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);

    up = true;
    await vi.waitFor(() => expect(age()).toBeLessThan(1_000));
  });

  it('does not pile up pings while one hangs', async () => {
    const ping = vi.fn(() => new Promise(() => undefined));
    start(ping);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(ping).toHaveBeenCalledTimes(1);
  });

  it('reports a file it cannot write and keeps the worker running', async () => {
    file = join(directory, 'missing', 'alive');
    start(() => Promise.resolve());
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('ENOENT')));
  });
});
