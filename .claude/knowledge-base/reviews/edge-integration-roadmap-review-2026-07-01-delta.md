# Review (delta) — ROADMAP-edge-integration.md after E→M rename + strict-template restructure

**Date:** 2026-07-01
**Scope:** the DELTA since the prior full review (v1.1, already absorbed) — the E→M milestone rename
+ the strict `/roadmap-init` template restructure. Design was NOT re-reviewed (unchanged).
**Reviewers:** 2 focused agents — rename/restructure integrity · M-numbering collision safety.

## Findings

### Integrity (rename + restructure) — RENAME_CLEAN
- No stray `E<N>`; no collateral sed damage (CWE-441 ids, env vars, `e2e` all intact).
- Dependency DAG survived intact + acyclic; critical path consistent with the deps.
- Template parity: 10 macro sections in template order; `### M<N>` h3; Objective/DoD/Deps/Top-risks on all 11.
- All v1.1 absorptions present (12 data routes, member-role mint, M3→M5/M8, M6/M7→M1, MCP-gateway, container e2e, per-verb 403 case).
- **LOW (pre-existing prose):** critical-path line says "M3 … rejoin at M8" but M3 feeds M5; "M6/M7 off-path children of M4" but they also dep M1. Editorial only.

### Collision safety (shared M-numbering with quality ROADMAP.md) — NEEDS_FIXES

| Finding | Sev | Evidence |
|---|---|---|
| **C1 — Cross-roadmap flip hazard.** The two files share M0–M9. No live corruption TODAY only by accident: `flip_milestone_checkbox.py` `_header_re` requires `###` (line 45), quality `ROADMAP.md` is `##`, and `release/SKILL.md` Step 7.5 hardcodes `--roadmap ROADMAP.md` (line 173). None is a designed guard. The obvious regex "bugfix" (`##`) → an edge-M<N> release flips the quality roadmap's `## M<N>`. Sharpest case: edge-M3 is theo-rag-driven; **quality-M3 (`CRAG web fallback, DEFERRED`) is the one quality milestone still `[ ]`** → an edge-M3 release could mark the deferred Tavily milestone shipped. | HIGH | verified in `flip_milestone_checkbox.py:45,136`, `release/SKILL.md:173,183`, both roadmap files |
| **C2 — The roadmap's safety premise is factually wrong.** It justifies "flip manually" with *"the regex matches neither `##`/`###` reliably"* — false: the regex matches `###` deterministically, and the edge headers ARE `###`. The tool WOULD flip the edge roadmap if pointed at it. The mitigation is documented on a wrong mental model → the manual-flip discipline is under-justified. | HIGH | `flip_milestone_checkbox.py:45` |
| **C3 — `roadmap-runs/` filename collision.** `_append_roadmap_run` writes `M<N>-<date>.md` with no roadmap qualifier (line 104). Quality already occupies `M0-…M9-…`. Edge M3 + quality M3 on the same date collide exactly → an amendment grafted onto the wrong audit record. | MEDIUM | `flip_milestone_checkbox.py:104`, existing `roadmap-runs/M*-*.md` |
| **C4 — No machine-readable plan→roadmap link.** The plan frontmatter contract defines only `milestone_id`; there is no `roadmap:` field. The mitigation ("cite the edge file in Baseline Context") is prose the flip step never reads. `select_next_milestone.py` + `flip_*` both default `--roadmap ROADMAP.md`. Not defense-in-depth. | MEDIUM | `cycle-roadmap.md`, `select_next_milestone.py:161`, `flip_milestone_checkbox.py:136` |
| File-scoping of a correctly-passed `--roadmap` IS honored (no glob/fallback). | INFO | both scripts read/write only `args.roadmap` |

## Recommended fix (reviewer #1 recommendation — honors "M<N>" + eliminates the collision)

**Renumber the edge roadmap M0–M10 → M10–M20** (continuing from the completed quality roadmap's max
M9). This keeps the user's `M<N>` preference, gives every milestone a **globally unique id** across
both files, and eliminates C1–C4 at the root (no shared number → no cross-flip, no run-file collision,
no ambiguous `milestone_id`). It is also the `/roadmap-feature` convention (append `M<N+1>`).

Alternative (if M0-based numbering is required): keep M0–M10 but (a) add a machine-readable
`roadmap:` frontmatter field + thread it through SKILL Step 7.5, (b) namespace run-files as
`{roadmap-stem}-M<N>-<date>.md`, (c) fix the false "matches neither" premise + the SKILL/script
`##` vs `###` inconsistency. More moving parts; not KISS.

## Verdict: NEEDS_FIXES

The rename is mechanically clean, but the shared M-numbering is a genuine collision hazard (verified
against the flip tooling) sitting one plausible regex edit away from silently marking the deferred
quality-M3 as shipped. Resolve the numbering (recommended: M10–M20) before driving this roadmap.

## Resolution (2026-07-01)

Absorbed the NEEDS_FIXES verdict at the root: renumbered the edge roadmap **M0–M10 → M10–M20**
(v1.2). The ranges are now **disjoint** from the quality `ROADMAP.md` (M0–M9), which eliminates all
four collision findings:
- **C1 (cross-flip)** — no shared number → no flip can touch the wrong roadmap, regardless of regex.
- **C2 (false premise)** — the "matches neither" text was removed; the flip note now states the disjoint-range fact.
- **C3 (run-file collision)** — `roadmap-runs/M10-…` through `M20-…` never collide with quality `M0-…M9-…`.
- **C4 (ambiguous milestone_id)** — `milestone_id: M<N>` with N∈[10,20] is globally unambiguous.

Integrity re-verified: 11 headers M10–M20, DAG acyclic + consistent, all v1.1 absorptions intact,
quality-roadmap references (M0–M9, M4, M5, #77, #113) preserved, 10 macro sections, critical-path
prose corrected. **Verdict: READY_TO_DRIVE.**
