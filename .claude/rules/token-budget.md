# Token budget — informational cost estimates

> **EXPLICIT DESIGN DECISION (2026-06-01):** Token consumption is NOT a gate in this engine. Quality is the only gate. The numbers below are INFORMATIONAL — they help engineers reason about workflow shape, NOT impose limits.
>
> No cycle, skill, or halt-loop refuses to start, refuses to continue, or caps its output based on tokens spent.

## Why this document still exists

After removing token-based gates, the numbers below remain useful for:

- **Cost transparency** — knowing whether a feature E2E roughly costs `20k` or `800k` informs operational decisions (e.g., when to run it in CI).
- **Shape comparison** — `/to-plan` is structurally cheaper than `/auto-plan --depth=full` because of what each does, not because one was budgeted lower.
- **Empirical baseline** — when actual run logs arrive, comparing measured cost to the estimate here surfaces design drift.

The numbers are estimates based on architecture, not empirical measurements. Update with run telemetry when available.

## Estimates per skill (informational)

### `cycle-plan` skills

| Skill | Typical estimate | Notes |
|---|---|---|
| `/to-plan` | 15-40k | Reads `.claude/rules/`, patterns skills frontmatter, repo state; writes plan |
| `/edge-case-plan` | 5-15k | Reads plan, applies pragmatic checklist |
| `/deps-audit` | 10-30k | Reads plan, parses ecosystem manifests, runs audit tools, writes report |
| `/plan-confidence` | 5-15k | Deterministic structural scoring (M2); no LLM calls in the scorer itself |
| `/plan-improve` | 10-30k per iteration | Halt-loop; the engine does not cap iterations — runs until target reached or no progress in N consecutive iterations |

**Full cycle-plan chain estimate:** 35-100k for a typical SHIPPABLE plan; higher when `/plan-improve` needs multiple iterations to converge. The chain runs as long as quality requires.

### `cycle-discover` skills

| Skill | Typical estimate | Notes |
|---|---|---|
| `/discover-plan` | 10-30k | Surveys `references/`, declares 4 coverage corners + questions |
| `/discover-edge-cases` | 5-15k | Applies edge-case checklist to the discovery plan |
| `/discover-execute` | 30-200k+ | Halt-loop; cost scales with question count, reference size, and web fetches. NO cap. |
| `/discover-confidence` | 5-15k | Deterministic structural scoring (M2) |
| `/discover-improve` | 20-60k per iteration | Halt-loop; runs until target reached |
| `/skill-writer` | 10-25k | Distills blueprint into a `*-patterns` skill |

**Full cycle-discover chain estimate:** 80-400k+ depending on depth and reference size. The chain runs as long as the blueprint requires.

### `cycle-implement`

| Skill | Typical estimate | Notes |
|---|---|---|
| `/implement` | 100k-1M+ | Halt-loop driving TDD task-by-task across N tasks. Cost scales linearly with task count and unit complexity. NO cap. |

**Reality:** a 20-task slice routinely costs 200-500k. A 100-task slice can cost 2M+. Honest engineering does not stop because of tokens; it stops when the plan is implemented and validated.

### `cycle-review`

| Skill | Typical estimate | Notes |
|---|---|---|
| `/review` (split mode, 5 agents) | 60-120k | Each sub-agent reads only the slice scope it owns |
| `/review` (fallback mode, single context) | 150-300k | When agents cannot split cleanly; one process reviews everything |
| `loop-*` sub-cycles (opted in via `project.yaml.cycles.review.loops`) | 50-300k each | `loop-code-review`, `loop-security-audit`, etc. Each is a full halt-loop. |

### `/auto-plan` (super-cycle)

| Mode | Typical estimate | Notes |
|---|---|---|
| `/auto-plan` depth=none | 35-100k | Orchestrates cycle-plan only |
| `/auto-plan` depth=light | 80-150k | cycle-discover (2-3 questions) + cycle-plan |
| `/auto-plan` depth=full (default) | 200-500k+ | cycle-discover (5-10+ questions) + cycle-plan + plan-improve. The canonical mode. |

## Full feature E2E (one slice end-to-end)

Adding the cycles together: `/auto-plan --depth=full` (200-500k) + `/implement` (200-500k for a typical slice) + `/dogfood-validate` (5-15k) + `/review` (60-300k) + optional loop-* (50-300k each). A complete slice typically costs **500k - 2M+** tokens.

This is by design. The engine produces blueprint-quality artifacts that survive scrutiny — that has a cost, and the engine does not pretend otherwise.

## Anti-patterns (do NOT do)

- **Refuse to start a cycle because it "looks expensive".** The engine does not gate on cost. If quality requires it, run it.
- **Cap a halt-loop's iterations to "save tokens".** Halt-loops terminate on convergence, not on iteration count.
- **Skip discover because `depth=full` is "too much".** A weak blueprint produces a weak plan produces weak implementation. The cycles compose; cutting depth in the first stage degrades every downstream stage.
- **Compress context via `/compact` to "make room".** Context compression is lossy. If you don't have room, start a new session — don't compress the load-bearing artifacts.

## When the user wants to bound cost

The user (NOT the engine) may declare scope to limit cost:

- **Smaller slice** — split the plan into multiple slices with smaller Goal SMART targets.
- **Skip discover** — `/auto-plan --depth=none` when prior art is rich and the user accepts the lower confidence.
- **Skip loop-* sub-cycles** — remove entries from `project.yaml.cycles.review.loops`.
- **Smaller `discover-plan`** — declare fewer research questions in the discovery plan.

These are user-driven scoping decisions, not engine-imposed caps.

## Honest gap

The numbers here are architectural estimates, not empirical measurements. As the engine accumulates run logs across consumers (Theo Database, theokit-tools, fastapi-todo-app dogfood), update this document with actual percentiles and revise the design where the estimate diverges materially from reality.

## Cross-references

- All cycle rules: `cycle-discover.md`, `cycle-plan.md`, `cycle-implement.md`, `cycle-review.md`
- Audit-trail rotation policy: `audit-trail-rotation.md`
- Loop engine convention: `loop-engine-convention.md`
