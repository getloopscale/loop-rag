# Edge Case Review — v8-m3-verdict-fork

Date: 2026-07-14
Tasks analyzed: 2 (T1.1 ADR + structural test, T2.1 roadmap annotation)
Cases found: 3 (EDGE: 1, NEGATIVE: 2 | MUST FIX: 2, SHOULD TEST: 0, DOCUMENT: 1)

The plan is doc-centric (an ADR + a roadmap annotation), so the only real boundary is the **structural test
reading files from disk**. Two genuine correctness bugs in that test surface below — both would let a broken
test pass or fail for the wrong reason, defeating the anti-confirmation-bias gate the milestone exists to
enforce.

## MUST FIX

### EC-1: "Confirming" is a substring of "Disconfirming" — the ordering assertion is self-defeating
- **Affected task:** T1.1
- **Kind:** NEGATIVE (a wrong match, not an extreme)
- **Family:** Format / String-matching
- **Scenario:** The plan's pseudo-code asserts `indexOf('Disconfirming') < indexOf('Confirming')` to prove the
  disconfirming evidence precedes the confirming evidence. But **"Disconfirming" literally contains the
  substring "confirming"**. A case-insensitive search `/confirming/i` for the "Confirming" heading would match
  INSIDE the "Disconfirming" heading (same or earlier index), so the ordering check becomes tautological /
  wrong — it can pass even if a real `## Confirming` section is absent, or mis-locate it.
- **Impact:** The core anti-confirmation-bias gate (roadmap risk 2) is not actually enforced — the whole point
  of the executable check is defeated.
- **Suggested fix:** Match **full heading lines**, not substrings: assert the file contains the exact lines
  `## Disconfirming evidence` and `## Confirming evidence`, and compare `text.indexOf('## Disconfirming
  evidence') < text.indexOf('## Confirming evidence')`. The `## ` anchor + full phrase eliminates the
  substring collision. (Add this as the assertion shape in T1.1's TDD.)

### EC-2: the structural test resolves repo-root paths from the wrong cwd
- **Affected task:** T1.1
- **Kind:** NEGATIVE (path resolution failure)
- **Family:** Resource / Path
- **Scenario:** The integration suite runs with cwd = `packages/core`, but the ADR (`.claude/knowledge-base/adrs/…`)
  and `ROADMAP-v8.md` live at the **repo root** (3+ levels up). A naive `fs.readFileSync('.claude/…')` or
  `readFileSync('ROADMAP-v8.md')` resolves against `packages/core` and throws ENOENT — the test fails not
  because the ADR is wrong but because the path is wrong.
- **Impact:** False RED — the test never goes green even with a correct ADR; or worse, a brittle path that
  breaks when the runner cwd changes.
- **Suggested fix:** Resolve repo-root explicitly from the test module: `const repoRoot = fileURLToPath(new
  URL('../../../../', import.meta.url))` (from `packages/core/tests/integration/eval/` → repo root), then
  `path.join(repoRoot, '.claude/knowledge-base/adrs/0006-…')` and `path.join(repoRoot, 'ROADMAP-v8.md')`.
  Mirror the driver's own `../../../.claude/…` repo-root resolution convention (`run-v8-m2-scale-law.ts:241`).

## DOCUMENT

### EC-3: the structural test proves SHAPE, not SUBSTANCE
- **Kind:** EDGE (a well-formed-but-hollow extreme)
- **Accepted risk:** A well-shaped ADR (right headings, resolving citations, verdict token) with shallow
  content would pass the test. This is consciously accepted: the test guards the mechanical
  anti-confirmation-bias ordering + citation resolution; `/review`'s domain agent reads the ADR for substance
  (proxy≠answer-quality caveats present, no overclaim, the M6 relax gate is fail-closed). Already noted in the
  plan's Drawbacks table. No code fix — the review layer covers it.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 1 | 2 | 2 | 0 | 1 |
| T2.1 | 0 | 0 | 0 | 0 | 0 |

**Coverage check:** the only boundary is the file-reading test; both its NEGATIVE failure modes (substring
collision, path resolution) are now MUST-FIX, and the SHAPE-not-SUBSTANCE edge is documented + covered by
`/review`. T2.1 (roadmap annotation) has no new boundary beyond the marker-count assertion (already exact-3).

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 + EC-2 into T1.1's TDD/Deep Dives before `/implement`.
