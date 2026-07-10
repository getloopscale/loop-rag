import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  createStubFrameSampler,
  createFfmpegFrameSampler,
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
