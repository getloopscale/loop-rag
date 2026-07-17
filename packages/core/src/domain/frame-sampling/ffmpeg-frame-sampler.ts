/**
 * System-ffmpeg frame sampler (ROADMAP-v2 M2, ADR D1/D3).
 *
 * Invokes the operator's system `ffmpeg` via `child_process.spawn` (stdlib) —
 * arm's-length "mere aggregation", NOT a bundled binary (ffmpeg-static ships a
 * GPL-3 build, rejected for a proprietary artifact). Zero npm dependency.
 *
 * Flow: write the video Buffer to a unique temp file (frame extraction needs a
 * SEEKABLE file, not a pipe) → spawn ffmpeg to write up to `maxFrames` PNGs at
 * 1 fps → read them back as Buffers → ALWAYS remove the temp dir in `finally`
 * (runs on success, error, and timeout-kill). Bounded by `maxFrames` + a
 * timeout that SIGKILLs the subprocess. ffmpeg absent / non-zero exit / timeout
 * all throw a typed `FrameExtractionError` (→ 422, never 500).
 */

import { spawn as nodeSpawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSemaphore, type Semaphore } from './semaphore.js';
import { FrameExtractionError } from './types.js';
import type { FrameSampleOptions, FrameSampler } from './types.js';

/** Minimal structural type of the spawn seam we use (test injection). */
export type SpawnLike = (command: string, args: readonly string[]) => ChildProcess;

/**
 * #82 — default ffmpeg concurrency, env-overridable via `LOOPKNOWLEDGE_FFMPEG_MAX_CONCURRENCY`.
 * Conservative (2): ffmpeg is CPU/memory heavy and the worker also runs OCR + embedding.
 */
function defaultMaxConcurrency(): number {
  const raw = Number.parseInt(process.env['LOOPKNOWLEDGE_FFMPEG_MAX_CONCURRENCY'] ?? '', 10);
  return Number.isInteger(raw) && raw > 0 ? raw : 2;
}

/**
 * Process-wide shared gate (lazy — env read once). Every sampler instance that does not
 * inject its own semaphore shares this ONE, so the bound is GLOBAL across concurrent uploads
 * regardless of how many sampler instances exist (the #82 fix; a per-instance gate would not
 * bound the fan-out).
 */
let sharedGate: Semaphore | undefined;
function getSharedGate(): Semaphore {
  sharedGate ??= createSemaphore(defaultMaxConcurrency());
  return sharedGate;
}

export interface FfmpegFrameSamplerOptions {
  /** ffmpeg binary path/name. Default `'ffmpeg'` (must be on PATH). */
  ffmpegPath?: string;
  /** Default frame budget when the caller does not pass `maxFrames`. Default 8. */
  defaultMaxFrames?: number;
  /** SECURITY — hard cap on each extracted frame's largest dimension (px). Bounds a
   * decode-bomb: a small malformed container can declare a huge resolution, so ffmpeg
   * downscales each frame to fit within `maxDimension`² (OCR needs no more than HD).
   * Default 1280. */
  maxDimension?: number;
  /** Extraction timeout in ms before SIGKILL. Default 60_000. */
  timeoutMs?: number;
  /** Input container extension for the temp file (hint only). Default `'mp4'`. */
  inputExt?: string;
  /** Injected spawn (test seam). Default `child_process.spawn`. */
  spawn?: SpawnLike;
  /** #82 — concurrency gate bounding in-flight ffmpeg spawns. Default: the process-wide
   * shared semaphore sized from `LOOPKNOWLEDGE_FFMPEG_MAX_CONCURRENCY` (2). Injected in tests. */
  semaphore?: Semaphore;
}

/** Run ffmpeg once, resolving on exit 0, rejecting (typed) on error/non-zero/timeout. */
function runFfmpeg(
  spawn: SpawnLike,
  ffmpegPath: string,
  args: string[],
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(ffmpegPath, args);
    } catch (err) {
      reject(new FrameExtractionError(`ffmpeg failed to spawn (${ffmpegPath})`, err, { ffmpegPath }));
      return;
    }
    let settled = false;
    let stderr = '';
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (onAbort !== undefined && signal !== undefined) signal.removeEventListener('abort', onAbort);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(() =>
        reject(new FrameExtractionError(`ffmpeg timed out after ${timeoutMs}ms`, null, { timeoutMs })),
      );
    }, timeoutMs);
    const onAbort =
      signal !== undefined
        ? (): void => {
            child.kill('SIGKILL');
            finish(() => reject(new FrameExtractionError('ffmpeg aborted', null, {})));
          }
        : undefined;
    if (signal !== undefined && onAbort !== undefined) signal.addEventListener('abort', onAbort);
    child.stderr?.on('data', (d: Buffer) => {
      // Bound the captured stderr so a chatty ffmpeg can't balloon memory.
      if (stderr.length < 4096) stderr += d.toString();
    });
    // MANDATORY: an unhandled 'error' event crashes Node.
    child.on('error', (err) => {
      finish(() =>
        reject(new FrameExtractionError(`ffmpeg process error (${ffmpegPath})`, err, { ffmpegPath })),
      );
    });
    child.on('close', (code) => {
      if (code === 0) finish(resolve);
      else
        finish(() =>
          reject(
            new FrameExtractionError(`ffmpeg exited with code ${code ?? 'null'}`, null, {
              code,
              stderr: stderr.slice(0, 512),
            }),
          ),
        );
    });
  });
}

export function createFfmpegFrameSampler(opts: FfmpegFrameSamplerOptions = {}): FrameSampler {
  const ffmpegPath = opts.ffmpegPath ?? 'ffmpeg';
  const defaultMaxFrames = opts.defaultMaxFrames ?? 8;
  const maxDimension = Math.max(16, opts.maxDimension ?? 1280);
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const inputExt = opts.inputExt ?? 'mp4';
  const spawn: SpawnLike = opts.spawn ?? nodeSpawn;
  // #82 — inject a custom gate for tests; otherwise share the process-wide one.
  const gate: Semaphore = opts.semaphore ?? getSharedGate();

  return {
    sampler: 'ffmpeg' as const,
    async sample(video: Buffer, sampleOpts?: FrameSampleOptions): Promise<Buffer[]> {
      if (!Buffer.isBuffer(video) || video.length === 0) {
        throw new FrameExtractionError('ffmpeg frame sampler: empty or non-buffer video input', null, {
          length: Buffer.isBuffer(video) ? video.length : 'not-a-buffer',
        });
      }
      const maxFrames = Math.max(1, sampleOpts?.maxFrames ?? defaultMaxFrames);
      const dir = await mkdtemp(join(tmpdir(), 'loopknowledge-frames-'));
      try {
        const inPath = join(dir, `input.${inputExt}`);
        await writeFile(inPath, video);
        // 1 frame/sec, capped at maxFrames; each frame downscaled to fit within
        // maxDimension² (SECURITY — bounds a decode-bomb's per-frame surface).
        const outPattern = join(dir, 'f-%03d.png');
        const vf = `fps=1,scale=${maxDimension}:${maxDimension}:force_original_aspect_ratio=decrease`;
        // #82 — acquire a permit BEFORE spawning ffmpeg so the process-wide count of
        // concurrent ffmpeg subprocesses never exceeds the gate; release in `finally` so a
        // timeout/non-zero-exit/abort throw still frees the slot (no permit leak).
        const release = await gate.acquire();
        try {
          await runFfmpeg(
            spawn,
            ffmpegPath,
            ['-loglevel', 'error', '-i', inPath, '-vf', vf, '-frames:v', String(maxFrames), '-y', outPattern],
            timeoutMs,
            sampleOpts?.signal,
          );
        } finally {
          release();
        }
        const files = (await readdir(dir))
          .filter((f) => f.startsWith('f-') && f.endsWith('.png'))
          .sort();
        const frames: Buffer[] = [];
        for (const f of files.slice(0, maxFrames)) frames.push(await readFile(join(dir, f)));
        return frames;
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
