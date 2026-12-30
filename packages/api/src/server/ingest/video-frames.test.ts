import { describe, expect, it, vi } from 'vitest';

import { warnWithoutFfmpeg } from './video-frames.js';

describe('warnWithoutFfmpeg', () => {
  it.each(['no-such-program-here', 'false'])('warns when %s does not run', async (command) => {
    const warn = vi.fn();
    await warnWithoutFfmpeg(warn, command);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('audio_only works'));
  });

  it('says nothing when the program runs', async () => {
    const warn = vi.fn();
    await warnWithoutFfmpeg(warn, 'true');
    expect(warn).not.toHaveBeenCalled();
  });
});
