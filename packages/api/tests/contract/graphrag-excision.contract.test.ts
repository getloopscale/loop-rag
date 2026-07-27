/**
 * ROADMAP-v9 M2 — the excision contract test.
 *
 * Plan: .claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md
 *
 * This file is the Goal's named metric. Each task of the plan APPENDS its own
 * describe block:
 *   T0.1 — the decision record (ADR 0009 supersedes 0006 on carrying cost)
 *   T1.1 — the narrowed strategy enum + the typed 422 naming the removal
 *   T1.2 — the query router is gone
 *   T2.1 — the graph/global retrievers are gone
 *   T2.2 — the LLM extractors are gone, the heuristic one is kept
 *   T2.3 — the community substrate + the two community routes are gone
 *   T2.4 — the narrowed GraphStore port and the narrowed barrels
 *   T3.1 — no LOOPKNOWLEDGE_GRAPH_* flag survives
 *   T3.2 — the three dependencies are gone from manifest AND lockfile
 *   T3.3 — no eval/dogfood asset references a removed strategy
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
/** <repo-root> — tests/contract -> tests -> api -> packages -> root */
export const REPO_ROOT = resolve(HERE, '../../../..');

const ADR_0009 = resolve(REPO_ROOT, '.claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md');
const ADR_0006 = resolve(REPO_ROOT, '.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md');

const FALSIFICATION_DENIAL_HEADING = '## Why this is NOT a falsification';

function readAdr0009(): string {
  return readFileSync(ADR_0009, 'utf8');
}

describe('T0.1 — ADR 0009 supersedes ADR 0006 on carrying-cost grounds', () => {
  it('adr_0009_exists_and_declares_supersedes_0006', () => {
    expect(existsSync(ADR_0009)).toBe(true);
    const body = readAdr0009();
    expect(body).toContain('**Supersedes:**');
    expect(body).toContain('0006-v8-corpus-scale-global-verdict');
  });

  it('adr_0006_carries_the_reciprocal_superseded_by_link', () => {
    const body = readFileSync(ADR_0006, 'utf8');
    const statusLine = body.split('\n').find((l) => l.startsWith('**Status:**'));
    expect(statusLine).toBeDefined();
    expect(statusLine).toContain('Superseded by');
    expect(statusLine).toContain('0009');
    // The v8-M3 structural gate invariant: disconfirming evidence still precedes confirming.
    const disconfirming = body.indexOf('## Disconfirming evidence');
    const confirming = body.indexOf('## Confirming evidence');
    expect(disconfirming).toBeGreaterThan(-1);
    expect(confirming).toBeGreaterThan(-1);
    expect(disconfirming).toBeLessThan(confirming);
  });

  it('adr_0009_declares_the_v8_m8_eval_declined_not_completed', () => {
    const body = readAdr0009();
    expect(body).toMatch(/^## Why this is NOT a falsification/m);
    expect(body).toContain('declined');
    expect(body).toContain('NORTH_STAR_INCONCLUSIVE');
  });

  it('adr_0009_falsification_guard_actually_split_the_document', () => {
    // EC-9: without this, a reworded heading makes the guard below scan an empty
    // set and pass vacuously, silently disarming the milestone's honesty check.
    const parts = readAdr0009().split(FALSIFICATION_DENIAL_HEADING);
    expect(parts.length).toBeGreaterThanOrEqual(2);
  });

  it('adr_0009_never_claims_falsification_outside_the_denial_section', () => {
    const body = readAdr0009();
    const parts = body.split(FALSIFICATION_DENIAL_HEADING);
    // parts[0] is everything before the denial section. parts[1] starts inside it and
    // runs to the next heading; take only up to the next '## ' to bound the section.
    const before = parts[0] ?? '';
    const afterSection = parts[1] ?? '';
    const nextHeading = afterSection.indexOf('\n## ');
    const after = nextHeading === -1 ? '' : afterSection.slice(nextHeading);
    for (const outside of [before, after]) {
      expect(outside).not.toMatch(/falsif/i);
    }
  });

  it('adr_0009_has_a_verification_reopen_condition', () => {
    const body = readAdr0009();
    expect(body).toMatch(/^## Verification/m);
    const idx = body.search(/^## Verification/m);
    const rest = body.slice(idx);
    const nextHeading = rest.indexOf('\n## ', 1);
    const section = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
    expect(section.length).toBeGreaterThanOrEqual(200);
  });

  it('adr_0009_declines_the_two_unwritten_proposals', () => {
    const body = readAdr0009();
    expect(body).toContain('TRD-2');
    expect(body).toContain('TRD-15');
    // They were audit suggestions, never files. Prove the files do not exist, so the
    // declination is honest rather than a claim that a real draft was retired.
    expect(existsSync(resolve(REPO_ROOT, '.claude/knowledge-base/adrs/0008-indice-de-grafo-derivado-best-effort.md'))).toBe(false);
    expect(existsSync(resolve(REPO_ROOT, '.claude/knowledge-base/adrs/0011-criterio-de-kill-do-graphrag.md'))).toBe(false);
  });

  it('adr_0009_lists_at_least_three_rejected_alternatives', () => {
    const body = readAdr0009();
    const idx = body.search(/^## Alternatives considered/m);
    expect(idx).toBeGreaterThan(-1);
    const rest = body.slice(idx);
    const nextHeading = rest.indexOf('\n## ', 1);
    const section = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
    const bullets = section.split('\n').filter((l) => l.startsWith('- **'));
    expect(bullets.length).toBeGreaterThanOrEqual(3);
  });
});
