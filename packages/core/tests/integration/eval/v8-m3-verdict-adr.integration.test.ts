/**
 * ROADMAP-v8 M3 — the executable structural gate for the verdict-fork ADR (0006).
 *
 * M3 is a DECISION milestone; its rigor is evidence fidelity + anti-confirmation-bias
 * ordering (roadmap risk 2), both mechanically checkable by reading the committed files.
 * This test asserts: the ADR exists, states the `CONDITIONAL GO` verdict, its
 * `## Disconfirming evidence` section PRECEDES `## Confirming evidence` (EC-1: matched as
 * FULL heading lines. Case-insensitively, "Disconfirming" contains "confirming", so a bare
 * `/confirming/i` search would self-match inside the disconfirming heading and defeat the
 * gate; matching the full `## Confirming evidence` line — capital C, `## ` prefix — avoids
 * that collision), the M1+M2 audit citations resolve on disk (EC-2: paths resolved from
 * repo root, cwd-independent), and ROADMAP-v8 M4-M6 carry the branch annotation.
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
const ADR_PATH = path.join(repoRoot, '.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md');
const ROADMAP_PATH = path.join(repoRoot, 'ROADMAP-v8.md');
const M1_AUDIT_REL = '.claude/knowledge-base/audits/v8-m1-hypothesis-2026-07-14.md';
const M2_AUDIT_REL = '.claude/knowledge-base/audits/v8-m2-scale-law-2026-07-14.md';
const BRANCH_MARKER = 'v8 branch (M3 D1): CONDITIONAL GO';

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

  it('v8_m3_adr_citations_resolve', () => {
    // Arrange
    const adr = readFileSync(ADR_PATH, 'utf8');

    // Assert — each cited audit exists on disk (EC-2 repo-root join) AND the ADR references its basename.
    for (const rel of [M1_AUDIT_REL, M2_AUDIT_REL]) {
      expect(existsSync(path.join(repoRoot, rel))).toBe(true);
      expect(adr).toContain(path.basename(rel));
    }
  });

  it('v8_m3_roadmap_m4_m6_annotated', () => {
    // Arrange
    const roadmap = readFileSync(ROADMAP_PATH, 'utf8');

    // Assert — the CONDITIONAL-GO branch marker appears exactly 3 times (M4, M5, M6).
    const count = roadmap.split(BRANCH_MARKER).length - 1;
    expect(count).toBe(3);
  });
});
