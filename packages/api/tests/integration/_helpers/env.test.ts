/**
 * Issue #73 (T1.1) — the integration lane must FAIL LOUDLY, never silently skip.
 * A lane that declares itself the integration lane (`REQUIRE_INTEGRATION=true`)
 * but has no `LOOPKNOWLEDGE_PG_URI` would otherwise skip all 105 tests and pass green —
 * neutralizing the #60/#61 tenant-isolation regression guards in CI.
 *
 * Pure unit test — the guard takes an INJECTED env, so no `process.env` mutation.
 */
import { describe, expect, it } from 'vitest';

import { assertIntegrationDbAvailable } from './env.js';

describe('assertIntegrationDbAvailable (issue #73 — fail-loud required lane)', () => {
  it('throws when the lane is required but no LOOPKNOWLEDGE_PG_URI is set', () => {
    expect(() => assertIntegrationDbAvailable({ REQUIRE_INTEGRATION: 'true' })).toThrow(/LOOPKNOWLEDGE_PG_URI/);
    expect(() => assertIntegrationDbAvailable({ REQUIRE_INTEGRATION: '1' })).toThrow(/#73/);
  });

  it('is a no-op when required AND a DB URL is present', () => {
    expect(() =>
      assertIntegrationDbAvailable({ REQUIRE_INTEGRATION: 'true', LOOPKNOWLEDGE_PG_URI: 'postgres://x/y' }),
    ).not.toThrow();
  });

  it('is a no-op when the lane is NOT required (local + contract lanes keep skipping)', () => {
    expect(() => assertIntegrationDbAvailable({})).not.toThrow();
    expect(() => assertIntegrationDbAvailable({ REQUIRE_INTEGRATION: 'false' })).not.toThrow();
    expect(() => assertIntegrationDbAvailable({ REQUIRE_INTEGRATION: '' })).not.toThrow();
  });
});
