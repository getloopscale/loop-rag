/**
 * ROADMAP-dogfood DF2 (T2.1) — evidence guard: the SDK scenario drives the injected
 * client (ctx.sdk) and NOT raw fetch, proving it dogfoods the typed SDK surface.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

describe('DF2 SDK dogfood evidence', () => {
  it('test_sdk_scenario_uses_the_injected_client', () => {
    const src = readFileSync(
      fileURLToPath(new URL('./scenarios/s012-sdk-journeys/scenario.ts', import.meta.url)),
      'utf8',
    );
    expect(src).toContain('ctx.sdk');
    // The SDK scenario must NOT fall back to raw HTTP — it proves the typed client works.
    expect(src).not.toMatch(/ctx\.fetch\(/);
  });
});
