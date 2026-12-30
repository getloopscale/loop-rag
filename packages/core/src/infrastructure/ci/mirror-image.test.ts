// mirror_image.py copies the published image into production's ECR by digest (publish.yml,
// mirror-prod). A copy that lands another digest, or overwrites an immutable tag, must fail the
// publish; its own Python tests say so, and this runs them where CI runs the repository's tests.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');

test('mirror_image.py copies by digest and refuses another digest', () => {
  const run = spawnSync(
    'python3',
    ['-I', '-m', 'unittest', 'discover', '-s', resolve(ROOT, '.github/scripts'), '-p', 'test_mirror_image.py'],
    { encoding: 'utf8' },
  );
  expect(run.status, run.stderr).toBe(0);
});
