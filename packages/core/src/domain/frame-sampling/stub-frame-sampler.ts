/**
 * Deterministic stub/fake frame sampler (ROADMAP-v2 M2). Keeps the video loader
 * + pipeline tests deterministic with no ffmpeg subprocess. Mirrors
 * `createStubTranscriptionProvider`.
 */

import { FrameExtractionError } from './types.js';
import type { FrameSampleOptions, FrameSampler } from './types.js';

export interface StubFrameSamplerOptions {
  /** The frame buffers to return for any input. Default: two tiny fake PNGs. */
  frames?: Buffer[];
}

/** Build a fake sampler that returns fixed frame buffers (bounded by `maxFrames`). */
export function createStubFrameSampler(opts: StubFrameSamplerOptions = {}): FrameSampler {
  const frames = opts.frames ?? [Buffer.from('fake-frame-0'), Buffer.from('fake-frame-1')];
  return {
    sampler: 'stub' as const,
    sample(video: Buffer, sampleOpts?: FrameSampleOptions): Promise<Buffer[]> {
      if (!Buffer.isBuffer(video) || video.length === 0) {
        return Promise.reject(
          new FrameExtractionError('stub frame sampler: empty or non-buffer video input', null, {
            length: Buffer.isBuffer(video) ? video.length : 'not-a-buffer',
          }),
        );
      }
      const max = sampleOpts?.maxFrames ?? 8;
      return Promise.resolve(frames.slice(0, max));
    },
  };
}
