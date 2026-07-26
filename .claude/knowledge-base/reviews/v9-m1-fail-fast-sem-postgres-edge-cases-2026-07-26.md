# Discover Edge Case Review — v9-m1-fail-fast-sem-postgres

Date: 2026-07-26
Discovery plan analyzed: `.claude/knowledge-base/discoveries/plans/v9-m1-fail-fast-sem-postgres-plan.md`
Research questions analyzed: 8
Edge cases found: 9 (MUST FIX: 3, SHOULD TEST: 4, DOCUMENT: 2)

Feasibility probe run before this review (all paths confirmed to exist on disk):
`openai-node/src/client.ts`, `stripe-node/src/stripe.core.ts`, `nango/docker-compose.yaml`,
`nango/packages/{shared,logs,runner,scheduler,pubsub,metering,email,feature-flags}/lib/env.ts`,
`r2r/py/core/base/providers/database.py`, `r2r/py/core/main/api/v3/system_router.py`,
`anythingllm/server/index.js`, `anythingllm/server/prisma/`, `composio/ts/`, `superglue/packages/`,
`pg-boss/src/`, `pg-boss/docker-compose.yaml`.

---

## MUST FIX

### EC-1: `anythingllm` is Prisma-backed — the plan's only strong candidate for a "deliberate degraded mode" peer may not exist
- **Affected question:** Q2 (opt-in mechanism), and by extension Q5
- **Family:** Interpretation / Reference path
- **Scenario:** The plan budgets a full hour to `anythingllm` on the assumption it "ships a deliberately DB-optional story". The feasibility probe found `anythingllm/server/prisma/` — AnythingLLM uses Prisma with a SQLite default, i.e. it does not run *without* a datastore; it runs with an **embedded** one. That is a materially different pattern: "zero-config datastore" is not "no datastore". If `/discover-execute` reads it expecting a degraded-mode flag, Fase A returns nothing and Q2 loses its primary source.
- **Impact:** Q2's recommendation on the opt-in mechanism collapses to a single source (or zero), which the two-source checkpoint would then downgrade to "single-sourced observation" — leaving M1's central design choice (what the opt-in looks like) unsupported by peer evidence.
- **Suggested fix:** Reframe Q2 to ask "**does the field prefer an explicit degraded-mode opt-in flag, or does it eliminate the degraded mode entirely by making the datastore zero-config (embedded SQLite / bundled compose)?**" — and add `pg-boss` + `r2r` deployment docs as Q2 sources. The absence of a degraded-mode flag across peers is a first-class finding, not a blocked question.

### EC-2: Q1's peers are a mix of SDKs and servers — merging them into one table will manufacture a false consensus
- **Affected question:** Q1 (guard location / timing / typed error)
- **Family:** Interpretation
- **Scenario:** `openai-node` and `stripe-node` are **client libraries**: a missing API key is a *caller* error, so raising in the constructor is natural and there is no "process" to refuse to boot. `nango`, `r2r`, `composio`, `superglue` are **servers**: a missing DB URI is a *deployment* error, and the honest response is to refuse to start. These answer different questions. A single "peer → eager|lazy" column would let a library's constructor-throw be counted as evidence for a server's boot-refusal.
- **Impact:** The blueprint could recommend "throw at construction" (library idiom) when the server idiom is "validate the whole env at boot and exit non-zero" — precisely the placement mistake that D4 exists to prevent, and the one that would put the guard inside `createApp` and turn CI red.
- **Suggested fix:** Split Q1's answer table into two clearly-labelled sub-tables — **library idiom** (`openai-node`, `stripe-node`) and **server idiom** (`nango`, `r2r`, `composio`, `superglue`) — and require the recommendation to draw its placement conclusion from the server sub-table only, using the library sub-table solely for the *error-message shape*.

### EC-3: Q4's parsimony verdict is stated as an assumption in the plan's Context rather than measured
- **Affected question:** Q4 (dependencies)
- **Family:** Citation
- **Scenario:** The plan's Context section asserts that `zod` is "already a declared dependency of `packages/api`". This review verified it (`zod ^3.25.0` under `dependencies` in `packages/api/package.json`, with no `envalid`/`joi`/`dotenv`/`@t3-oss` present), but the plan presented it as background rather than as a measured claim with a citation. If it had been wrong, the parsimony-ladder rung-4 recommendation would have been built on a false premise and no checkpoint would have caught it.
- **Impact:** A wrong premise here propagates directly into `/to-plan` as "just use zod, we already have it".
- **Suggested fix:** Move the claim into Q4's expected-answer shape as a required measured row — "theo-rag declared env-validation deps: `zod ^3.25.0` (`packages/api/package.json`), no `envalid`/`joi`/`dotenv`" — so the blueprint carries the evidence rather than inheriting the assumption.

---

## SHOULD TEST

### EC-4: Q8 may legitimately return zero hits across every peer
- **Affected question:** Q8 (tests for readiness under a degraded dependency)
- **Suggested halt-loop checkpoint:** Before marking Q8 BLOCKED, confirm the grep ran against all four in-scope projects with ≥ 3 query variants. If all are genuinely empty, record Q8 as **answered with a negative finding** — "no in-scope peer tests its readiness endpoint under a simulated dependency outage" — not as BLOCKED. A measured absence is evidence; it tells theo-rag it would be *ahead* of its peers on M1's DoD bullet 4, and it must not be laundered into a blocked gap.

### EC-5: `nango` has ≥ 8 separate `lib/env.ts` files across workspaces — a single Read will misrepresent the pattern
- **Affected question:** Q1, Q6
- **Suggested halt-loop checkpoint:** For `nango`, require Fase B to read **at least 3** distinct `packages/*/lib/env.ts` files plus the shared one (`nango/packages/shared/lib/env.ts`) before answering. A per-workspace env module is itself the architectural finding (env validation is decentralised per service, not a single composition-root check) and one sample cannot establish it.

### EC-6: Q3 conflates two independent sub-questions — probe *separation* and probe *composition*
- **Affected question:** Q3
- **Suggested halt-loop checkpoint:** Require Q3's blueprint section to answer the two parts separately and mark each with its own source count: (a) liveness-vs-readiness separation, (b) multi-dependency composition (all-or-nothing vs required/optional). The M1 DoD bullet 3 (readiness must also probe the queue) rests entirely on (b); if (b) is single-sourced while (a) has four sources, an undifferentiated section would let (a)'s confidence carry (b).

### EC-7: The blueprint could recommend a readiness change without checking it against this repo's own deploy gate
- **Affected question:** Q3
- **Suggested halt-loop checkpoint:** Before finalising the Q3 recommendation, read `scripts/deploy-dev.sh` (which polls both `/v1/healthz` and `/v1/healthz/ready`) and state explicitly whether the recommended readiness semantics would change that gate's behaviour. `ROADMAP-v9.md` flags this as top risk #2; the blueprint must confront it rather than leave it for `/to-plan` to discover.

---

## DOCUMENT

### EC-8: The Kubernetes normative contract is not fetchable under the current allowlist
- **Accepted risk:** `kubernetes.io` is commented out in `.claude/rules/discover-web-allowlist.txt`, so the specification's own statement about what a pod should report when it is up but cannot persist cannot be cited. ADR D3 already declares this and scopes Q3 to empirical peer behaviour. Accepted because the decision M1 needs is answerable empirically (what peers do) and because amending the allowlist mid-discovery would be a scope change. The blueprint records it as an open question recommending an allowlist amendment — it must not state the k8s contract as fact.

### EC-9: Reference clones are unpinned snapshots
- **Accepted risk:** The plan cites `.claude/knowledge-base/references/*` without recording each clone's commit SHA or clone date, so a future reader cannot reproduce a citation exactly if the clone is later refreshed. Accepted because the clones are read-only for the duration of this cycle (enforced by `hooks/boundary-check.sh`), the citations are line-exact against the tree as it exists now, and pinning eight repos would cost budget that Q1–Q8 need more. Mitigation already in place: `/discover-confidence`'s `check_reference_citations.py` re-verifies every cited path at scoring time, so drift surfaces as a failed hard cap rather than as a silent lie.

---

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 2 | 1 (EC-2) | 1 (EC-5) | 0 |
| Q2 | 1 | 1 (EC-1) | 0 | 0 |
| Q3 | 3 | 0 | 2 (EC-6, EC-7) | 1 (EC-8) |
| Q4 | 1 | 1 (EC-3) | 0 | 0 |
| Q5 | 1 | 0 (shares EC-1) | 0 | 0 |
| Q6 | 1 | 0 | 1 (EC-5, shared) | 0 |
| Q7 | 0 | 0 | 0 | 0 |
| Q8 | 1 | 0 | 1 (EC-4) | 0 |
| plan-wide | 1 | 0 | 0 | 1 (EC-9) |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT

Three MUST FIX items, all cheap and all of the same kind: the plan is well-scoped but has three places
where an **assumption was carried as background instead of being measured** — that AnythingLLM offers a
DB-less mode (EC-1), that library and server idioms are comparable (EC-2), and that `zod` is already
installed (EC-3, which happens to be true but was unverified when written). None require new questions or
new reference projects; each is a reframing or a table split within the existing scope. Absorb all three
into plan v1.1, then proceed to `/discover-plan-confidence`.
