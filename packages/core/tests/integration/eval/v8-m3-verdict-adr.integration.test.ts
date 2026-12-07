/**
 * ROADMAP-v8 M3: the executable structural gate for the verdict-fork ADR (0006).
 *
 * M3 is a DECISION milestone; its rigor is evidence fidelity + anti-confirmation-bias
 * ordering (roadmap risk 2), both mechanically checkable by reading the committed files.
 * This test asserts: the ADR exists, states the `CONDITIONAL GO` verdict, and its
 * `## Disconfirming evidence` section PRECEDES `## Confirming evidence` (EC-1: matched as
 * FULL heading lines. Case-insensitively, "Disconfirming" contains "confirming", so a bare
 * `/confirming/i` search would self-match inside the disconfirming heading and defeat the
 * gate; matching the full `## Confirming evidence` line, capital C and `## ` prefix, avoids
 * that collision).
 *
 * Two checks were retired with the files they read (#240): that the M1 and M2 audits under
 * `.claude/` exist, and that `ROADMAP-v8.md` marks M4 to M6. Neither file is versioned any
 * more, so the checks passed only on a machine that still had them.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// EC-2: the integration suite runs with cwd=packages/core, but these artifacts live at the
// repo root. This module is at packages/core/tests/integration/eval/, so repo root is 5 dirs
// up (eval → integration → tests → core → packages → root). Resolve from this module's URL so
// the paths are cwd-independent (mirrors run-v8-m2-scale-law.ts's repo-root convention).
const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
const ADR_PATH = path.join(repoRoot, 'docs/adrs/0006-v8-corpus-scale-global-verdict.md');

describe('v8-m3 verdict-fork ADR — structural gate', () => {
  it('v8_m3_adr_exists_with_disconfirming_first', () => {
    // Arrange — read the decision ADR from the repo-root-resolved path.
    expect(existsSync(ADR_PATH)).toBe(true);
    const adr = readFileSync(ADR_PATH, 'utf8');

    // Assert — the verdict token is present.
    expect(adr).toContain('CONDITIONAL GO');

    // Assert (EC-1) — full heading lines, NOT a bare 'Confirming' substring (which lives
    // inside 'Disconfirming'). Disconfirming evidence MUST come first (anti-confirmation-bias).
    const disIdx = adr.indexOf('## Disconfirming evidence');
    const conIdx = adr.indexOf('## Confirming evidence');
    expect(disIdx).toBeGreaterThanOrEqual(0);
    expect(conIdx).toBeGreaterThanOrEqual(0);
    expect(disIdx).toBeLessThan(conIdx);
  });
});
