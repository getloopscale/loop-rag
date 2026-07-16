/**
 * `@usetheo/rag/frame-sampling` barrel (ROADMAP-v2 M2) — the FrameSampler port +
 * its stub and system-ffmpeg implementations.
 */

export type { FrameSampler, FrameSampleOptions } from './types.js';
export { FrameExtractionError } from './types.js';
export { createStubFrameSampler } from './stub-frame-sampler.js';
export type { StubFrameSamplerOptions } from './stub-frame-sampler.js';
export { createFfmpegFrameSampler } from './ffmpeg-frame-sampler.js';
export type { FfmpegFrameSamplerOptions, SpawnLike } from './ffmpeg-frame-sampler.js';
export { createSemaphore } from './semaphore.js';
export type { Semaphore } from './semaphore.js';
