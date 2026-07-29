import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  createStubFrameSampler,
  createFfmpegFrameSampler,
  createSemaphore,
  FrameExtractionError,
  type SpawnLike,
} from './index.js';

/** A fake ChildProcess driven by tests. */
class FakeChild extends EventEmitter {
  stderr = new EventEmitter();
  killed = false;
  kill(_signal?: string): boolean {
    this.killed = true;
    return true;
  }
}

const ffmpegOnPath = spawnSync('ffmpeg', ['-version']).status === 0;

describe('createStubFrameSampler (M2 T1.1)', () => {
  it('returns the injected frames (bounded by maxFrames)', async () => {
    const s = createStubFrameSampler({ frames: [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')] });
    expect(s.sampler).toBe('stub');
    const frames = await s.sample(Buffer.from('video'), { maxFrames: 2 });
    expect(frames).toHaveLength(2);
  });

  it('throws a typed error on empty/non-buffer input', async () => {
    const s = createStubFrameSampler();
    await expect(s.sample(Buffer.alloc(0))).rejects.toBeInstanceOf(FrameExtractionError);
  });
});

describe('createFfmpegFrameSampler (M2 T1.2)', () => {
  /** Fake spawn that writes N fake PNGs to the output dir then closes 0. */
  function successSpawn(nFrames: number): { spawn: SpawnLike; calls: string[][] } {
    const calls: string[][] = [];
    const spawn: SpawnLike = (_cmd, args) => {
      calls.push([...args]);
      const child = new FakeChild();
      const outPattern = args[args.length - 1]!; // .../f-%03d.png
      const dir = dirname(outPattern);
      void (async () => {
        for (let i = 1; i <= nFrames; i++) {
          await writeFile(join(dir, `f-${String(i).padStart(3, '0')}.png`), Buffer.from(`frame-${i}`));
        }
        child.emit('close', 0);
      })();
      return child as unknown as ReturnType<SpawnLike>;
    };
    return { spawn, calls };
  }

  it('spawns ffmpeg with the expected argv and returns the extracted frames', async () => {
    const { spawn, calls } = successSpawn(3);
    const s = createFfmpegFrameSampler({ spawn });
    const frames = await s.sample(Buffer.from('mp4-bytes'), { maxFrames: 3 });
    expect(frames).toHaveLength(3);
    expect(frames[0]!.toString()).toContain('frame-1');
    const argv = calls[0]!;
    expect(argv).toContain('-i');
    expect(argv).toContain('-frames:v');
    expect(argv[argv.indexOf('-frames:v') + 1]).toBe('3');
    // the -vf value carries fps + a resolution cap (SECURITY: bound decode-bomb surface)
    const vf = argv[argv.indexOf('-vf') + 1]!;
    expect(vf).toContain('fps=1');
    expect(vf).toContain('scale=');
    expect(vf).toContain('force_original_aspect_ratio=decrease');
  });

  it('honors a custom maxDimension in the scale filter (resolution cap)', async () => {
    const { spawn, calls } = successSpawn(1);
    const s = createFfmpegFrameSampler({ spawn, maxDimension: 640 });
    await s.sample(Buffer.from('mp4'), { maxFrames: 1 });
    const vf = calls[0]![calls[0]!.indexOf('-vf') + 1]!;
    expect(vf).toContain('scale=640:640');
  });

  it('cleans up the temp dir even on a non-zero exit (typed error)', async () => {
    let outDir = '';
    const spawn: SpawnLike = (_cmd, args) => {
      outDir = dirname(args[args.length - 1]!);
      const child = new FakeChild();
      setImmediate(() => {
        child.stderr.emit('data', Buffer.from('decode error'));
        child.emit('close', 1);
      });
      return child as unknown as ReturnType<SpawnLike>;
    };
    const s = createFfmpegFrameSampler({ spawn });
    await expect(s.sample(Buffer.from('bad'))).rejects.toBeInstanceOf(FrameExtractionError);
    // temp dir removed in finally
    const { existsSync } = await import('node:fs');
    expect(existsSync(outDir)).toBe(false);
  });

  it('throws a typed error when ffmpeg is absent (spawn error event)', async () => {
    const spawn: SpawnLike = () => {
      const child = new FakeChild();
      setImmediate(() => child.emit('error', Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' })));
      return child as unknown as ReturnType<SpawnLike>;
    };
    const s = createFfmpegFrameSampler({ spawn, ffmpegPath: 'ffmpeg' });
    await expect(s.sample(Buffer.from('x'))).rejects.toBeInstanceOf(FrameExtractionError);
  });

  it('times out and SIGKILLs a hung ffmpeg, and still cleans up the temp dir', async () => {
    let killed = false;
    let outDir = '';
    const spawn: SpawnLike = (_cmd, args) => {
      outDir = dirname(args[args.length - 1]!);
      const child = new FakeChild();
      const realKill = child.kill.bind(child);
      child.kill = (sig?: string) => {
        killed = true;
        return realKill(sig);
      };
      return child as unknown as ReturnType<SpawnLike>; // never emits close → timeout fires
    };
    const s = createFfmpegFrameSampler({ spawn, timeoutMs: 30 });
    await expect(s.sample(Buffer.from('x'))).rejects.toBeInstanceOf(FrameExtractionError);
    expect(killed).toBe(true);
    const { existsSync } = await import('node:fs');
    expect(existsSync(outDir)).toBe(false); // finally cleanup runs on the timeout path too
  });

  it('rejects empty/non-buffer input before spawning', async () => {
    let spawned = false;
    const spawn: SpawnLike = () => {
      spawned = true;
      return new FakeChild() as unknown as ReturnType<SpawnLike>;
    };
    const s = createFfmpegFrameSampler({ spawn });
    await expect(s.sample(Buffer.alloc(0))).rejects.toBeInstanceOf(FrameExtractionError);
    expect(spawned).toBe(false);
  });

  it.skipIf(!ffmpegOnPath)(
    'REAL ffmpeg: extracts ≥1 frame from a generated 2s test clip',
    async () => {
      // Generate a tiny real mp4 with ffmpeg (testsrc), then sample it.
      const { spawnSync: sync } = await import('node:child_process');
      const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
      const { tmpdir } = await import('node:os');
      const dir = mkdtempSync(join(tmpdir(), 'loopknowledge-realvid-'));
      try {
        const clip = join(dir, 'clip.mp4');
        const gen = sync('ffmpeg', [
          '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x120:rate=5', '-y', clip,
        ]);
        expect(gen.status).toBe(0);
        const video = readFileSync(clip);
        const s = createFfmpegFrameSampler({ timeoutMs: 30_000 });
        const frames = await s.sample(video, { maxFrames: 2 });
        expect(frames.length).toBeGreaterThanOrEqual(1);
        expect(frames[0]!.length).toBeGreaterThan(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('createSemaphore (#82)', () => {
  it('allows up to `permits` concurrent holders; the surplus waits FIFO', async () => {
    const sem = createSemaphore(2);
    const r1 = await sem.acquire();
    await sem.acquire();
    expect(sem.available).toBe(0);
    let thirdAcquired = false;
    const p3 = sem.acquire().then((r) => {
      thirdAcquired = true;
      return r;
    });
    await Promise.resolve(); // flush microtasks
    expect(thirdAcquired).toBe(false); // no free permit → blocked
    r1(); // release one → hands the permit straight to the FIFO waiter
    await p3;
    expect(thirdAcquired).toBe(true);
  });

  it('release is idempotent — double-calling never over-counts the pool', async () => {
    const sem = createSemaphore(1);
    const r = await sem.acquire();
    r();
    r(); // second call is a no-op
    expect(sem.available).toBe(1); // not 2
  });

  it('floors permits at 1 (a 0/negative size still admits one)', async () => {
    const sem = createSemaphore(0);
    const r = await sem.acquire();
    expect(sem.available).toBe(0);
    r();
    expect(sem.available).toBe(1);
  });
});

describe('createFfmpegFrameSampler — bounded ffmpeg concurrency (#82)', () => {
  // A spawn seam that tracks how many ffmpeg subprocesses are in-flight at once and closes
  // each after a macrotask, so several sample() calls genuinely overlap.
  function countingSpawn(): { spawn: SpawnLike; maxInFlight: () => number } {
    let inFlight = 0;
    let peak = 0;
    const spawn: SpawnLike = (_cmd, _args) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      const child = new FakeChild();
      setTimeout(() => {
        inFlight--;
        child.emit('close', 0);
      }, 15);
      // FakeChild implements exactly the slice the sampler consumes (`on`, `kill`,
      // `stderr`); `SpawnLike` is typed to node's full ChildProcess, so the double
      // needs an explicit cast at the seam.
      return child as unknown as ReturnType<SpawnLike>;
    };
    return { spawn, maxInFlight: () => peak };
  }

  /**
   * Como `countingSpawn`, mas o fechamento é EXPLÍCITO — nenhum `setTimeout`.
   *
   * ── Por que existe (#185) ──────────────────────────────────────────────────────────
   * O `countingSpawn` fecha cada filho após 15 ms de relógio. Para N chamadas se
   * sobreporem, as N precisam ser criadas dentro dessa janela — e sob carga (a lane cheia
   * roda 133 arquivos) o event loop atrasa o suficiente para o primeiro timer disparar
   * antes do último spawn. O `peak` então fica abaixo de N **sem que haja defeito algum**
   * no código sob teste.
   *
   * Aqui nada fecha até `releaseAll()` ser chamado, então a sobreposição é garantida por
   * construção em vez de por velocidade da máquina. A asserção continua a mesma; o que
   * sai é a dependência de relógio.
   */
  function manualSpawn(): {
    spawn: SpawnLike;
    maxInFlight: () => number;
    releaseAll: () => void;
    waitForSpawns: (n: number) => Promise<void>;
  } {
    let inFlight = 0;
    let peak = 0;
    let released = false;
    const children: FakeChild[] = [];
    // Espera pelo EVENTO (o N-ésimo spawn), não por um número de ticks. Quantos ticks o
    // sampler gasta antes de spawnar é detalhe de implementação dele; acoplar o teste a
    // esse número é reintroduzir a fragilidade por outra porta.
    let aguardando: { n: number; resolve: () => void } | null = null;
    const spawn: SpawnLike = (_cmd, _args) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      if (aguardando !== null && peak >= aguardando.n) {
        aguardando.resolve();
        aguardando = null;
      }
      const child = new FakeChild();
      if (released) {
        // Nasceu depois da liberação: fecha sozinho. Sem isto, um `sample()` que chegasse
        // ao spawn tardiamente ficaria pendurado para sempre e o teste expiraria — foi
        // exatamente o que aconteceu na primeira versão desta correção.
        setImmediate(() => {
          inFlight--;
          child.emit('close', 0);
        });
      } else {
        children.push(child);
      }
      return child as unknown as ReturnType<SpawnLike>;
    };
    const releaseAll = (): void => {
      released = true;
      for (const child of children.splice(0)) {
        inFlight--;
        child.emit('close', 0);
      }
    };
    const waitForSpawns = (n: number): Promise<void> =>
      peak >= n
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            aguardando = { n, resolve };
          });
    return { spawn, maxInFlight: () => peak, releaseAll, waitForSpawns };
  }

  it('never runs more ffmpeg subprocesses than the gate permits (permits=2, 6 uploads)', async () => {
    const { spawn, maxInFlight } = countingSpawn();
    const sampler = createFfmpegFrameSampler({ spawn, semaphore: createSemaphore(2) });
    await Promise.all(Array.from({ length: 6 }, () => sampler.sample(Buffer.from('vid'))));
    expect(maxInFlight()).toBe(2); // bounded — never 6
  });

  it('control — a wide gate lets all uploads run concurrently (proves the gate is what bounds it)', async () => {
    // #185: usa `manualSpawn` porque o `countingSpawn` fecha por RELÓGIO (15 ms), e sob
    // carga o primeiro timer dispara antes do último spawn — a falha era da máquina, não
    // do código. Aqui nada fecha até `releaseAll()`, então a sobreposição é construída.
    const { spawn, maxInFlight, releaseAll, waitForSpawns } = manualSpawn();
    const sampler = createFfmpegFrameSampler({ spawn, semaphore: createSemaphore(10) });

    const running = Promise.all(
      Array.from({ length: 6 }, () => sampler.sample(Buffer.from('vid'))),
    );
    // Espera os 6 chegarem ao spawn — nada fecha até `releaseAll()`, então se a porta larga
    // de fato não bloqueia, os 6 chegam. Se ela bloquear (o defeito que este teste vigia),
    // isto expira, e a expiração É a falha correta.
    await waitForSpawns(6);
    const peakEnquantoTodosAbertos = maxInFlight();
    releaseAll();
    await running;

    expect(peakEnquantoTodosAbertos).toBe(6); // all 6 overlap when the gate is not the limit
  });

  it('a permit is released even when ffmpeg fails (no leak → later uploads still proceed)', async () => {
    // First 2 spawns fail; the gate (permits=1) must still free its slot so all 3 complete.
    let n = 0;
    const spawn: SpawnLike = (_cmd, _args) => {
      const child = new FakeChild();
      const code = n++ < 2 ? 1 : 0; // first two exit non-zero
      setTimeout(() => child.emit('close', code), 5);
      return child as unknown as ReturnType<SpawnLike>;
    };
    const sampler = createFfmpegFrameSampler({ spawn, semaphore: createSemaphore(1) });
    const results = await Promise.allSettled(
      Array.from({ length: 3 }, () => sampler.sample(Buffer.from('vid'))),
    );
    // 2 rejected (ffmpeg exit 1), 1 fulfilled — and crucially the run completed (no deadlock
    // from a leaked permit; a leak would hang the 2nd/3rd acquire forever).
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});
