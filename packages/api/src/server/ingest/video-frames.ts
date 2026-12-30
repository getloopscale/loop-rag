import { spawn } from 'node:child_process';

/**
 * Says when the process starts that it cannot take frames of a video. The image has no `ffmpeg`, and
 * nobody knew until a video failed (#462). A video sent with `video_mode=audio_only` does not need it.
 */
export function warnWithoutFfmpeg(warn: (message: string) => void, command = 'ffmpeg'): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn(command, ['-version'], { stdio: 'ignore' });
    const missing = (): void => {
      warn('ffmpeg does not run here, so a video fails in the audio_video and video_only modes; audio_only works');
      resolve();
    };
    child.once('error', missing);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else missing();
    });
  });
}
