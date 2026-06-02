# Blueprint: {Title}

> **Version 1.0** — one-paragraph executive summary explaining what this blueprint synthesizes, which reference projects were investigated, and what decisions it informs.

**Slug:** `{kebab-case-slug}`
**Source plan:** `.claude/knowledge-base/discoveries/plans/{slug}-plan.md`
**Owner:** {name or handle}
**Generated:** {YYYY-MM-DD} via `/discover-execute`
**Confidence verdict:** {SHIPPABLE | SHIPPABLE_WITH_CAVEATS | NON_SHIPPABLE | INVALID} (updated by `/discover-confidence`)

## Context

What motivated this discovery, what evidence triggered it. (Inherited from the discovery plan.)

## Objective

One sentence: what the blueprint enables the reader to decide.

---

## Coverage Corner 1 — Integration Tests

> One subsection per in-scope reference project. Each subsection populated by `/discover-execute` from research questions mapped to this corner. Empty subsections trigger a `discover-confidence` hard cap.

### Mem0

How Mem0 tests integration scenarios:

- **Pattern**: {description with citation `.claude/knowledge-base/references/mem0/mem0-ts/tests/...:line`}
- **Fixtures**: {how they set up Postgres / pgvector / LLM stubs}
- **Coverage**: {what they assert vs what they leave to unit tests}

Code example (with citation):

```ts
// .claude/knowledge-base/references/mem0/mem0-ts/tests/example.test.ts:42
{cited snippet}
```

### Letta

{same shape}

### LangMem

{same shape}

---

## Coverage Corner 2 — Dependencies

### Mem0

Runtime + dev dependencies (with versions and justification):

| Dependency | Version | Why | Citation |
|---|---|---|---|
| `pgvector` | `^X.Y` | embedding store | `.claude/knowledge-base/references/mem0/mem0-ts/package.json:N` |
| `openai` | `^X.Y` | LLM extraction provider | `.claude/knowledge-base/references/mem0/mem0-ts/package.json:N` |

### Letta

{same shape — pyproject.toml or requirements.txt}

### LangMem

{same shape}

---

## Coverage Corner 3 — Tools

### Mem0

- **Build / test / lint**: {commands cited from README / package.json scripts / Makefile}
- **Local dev story**: {Docker compose? Standalone Postgres? Setup steps}
- **CI shape**: {GitHub Actions / GitLab / etc. — cite the workflow file}

### Letta

{same shape}

### LangMem

{same shape}

---

## Coverage Corner 4 — Techniques

### {Technique name 1} — {short tagline}

How each project implements this technique:

| Project | Approach | Citation |
|---|---|---|
| Mem0 | {description} | `.claude/knowledge-base/references/mem0/.../file.py:N` |
| Letta | {description} | `.claude/knowledge-base/references/letta/.../file.py:N` |
| LangMem | {description} | `.claude/knowledge-base/references/langmem/.../file.py:N` |

Notable differences worth calling out: {one paragraph + citation per claim}.

### {Technique name 2}

{same shape — one technique per major investigation question}

---

## Cross-cutting Comparison

A consolidated side-by-side view across the four corners:

| Dimension | Mem0 | Letta | LangMem |
|---|---|---|---|
| Integration-test style | {one line + citation} | {} | {} |
| Primary deps | {} | {} | {} |
| Local dev story | {} | {} | {} |
| Signature technique | {} | {} | {} |

## ADRs

Decisions that emerged from the synthesis. Each MUST have alternatives + rationale + consequences.

### D1 — {decision name}

**Decision:** {what was decided based on the evidence above}.

**Rationale:** {why this approach — citing the evidence above}.

**Alternatives considered:** {what was rejected and why}.

**Consequences:** {what this enables for the project / what it constrains}.

### D2 — {decision name}

{same shape}

## Recommendations for the project

Concrete next steps that the blueprint informs. Each recommendation links to:
- The research question(s) it answers
- The ADR(s) it implements
- The project rule it respects (architecture.md, testing.md, etc.)

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | {recommendation} | Q1, D1, architecture.md § X | HIGH / MEDIUM / LOW |
| 2 | {recommendation} | Q2, D2 | HIGH / MEDIUM / LOW |

## Blocked questions (if any)

| Question | Reason | Suggested human follow-up |
|---|---|---|
| Q5 | `.claude/knowledge-base/references/letta/letta/services/memory.py:142` does not exist — file may have been renamed | Search for moved file; if not found, re-execute Q5 with revised path |

## Halt-loop progress (audit trail)

- Iterations used: N / max
- Questions answered: N / total
- Questions blocked: N
- Citations verified: N
- Promise emitted at iteration: {N}

## Compaction Boundary

> Required when downstream `/to-plan` runs in the same session as `/discover-execute`. May be omitted if the blueprint preamble declares `compaction_boundary_required: false`. See `discover-blueprint-golden-rule.md § Compaction Boundary` for the soft-cap rule.

### Preserved for downstream phases
- This blueprint (`.claude/knowledge-base/discoveries/blueprints/{slug}-blueprint.md`)
- Confidence snapshot (`.claude/knowledge-base/discoveries/snapshots/{slug}/score.json`)
- Consumer project state (`.claude/project.yaml`, `.claude/rules/`)
- The active topic slug: `{slug}`
- Any `*-patterns` skill produced from this blueprint (if `/skill-register` ran)

### Discarded (no longer required for `/to-plan`)
- Raw research browsing of `.claude/knowledge-base/references/<...>/` source files
- Intermediate halt-loop iterations (kept in `.progress-{slug}.json` audit trail only)
- Conversational reasoning leading to the ADRs and Recommendations sections
- WebFetch raw content (only the snapshot files matter — URLs are volatile)

### Critical decisions captured below this point
1. ADRs D1, D2, ... — see `## ADRs` above
2. Recommendations 1-N — see `## Recommendations for the project` above
3. Cross-cutting comparisons — see `## Cross-cutting Comparison` above
4. Per-corner findings — see `## Coverage Corner 1-4` above

If any decision was made during the halt-loop but is NOT captured in the sections above, it is at risk of being lost during compaction. Add it now BEFORE compaction is requested.

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/{slug}-plan.md`
- Confidence report: `.claude/knowledge-base/reviews/{slug}-confidence-{YYYY-MM-DD}.md` (generated by `/discover-confidence`)
- Linked the project rules: `.claude/rules/architecture.md`, `.claude/rules/testing.md`, `.claude/rules/public-copy.md`
