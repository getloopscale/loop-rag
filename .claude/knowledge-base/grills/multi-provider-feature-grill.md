---
slug: multi-provider
generated_by: roadmap-feature
new_milestone_id: M7
date: 2026-06-24
status: completed
---

# Roadmap feature grill — multi-provider (M7)

## Q1 — What & why now?

Add a 2nd LLM provider (Anthropic/Claude) + a 2nd embedder provider (Cohere/Voyage, hosted)
behind the existing DIP ports (`LlmProvider`, `Embedder`), removing the single-vendor OpenAI
lock-in. **Why now:** #1 strategic weakness from the 2026 competitiveness review; ports already
exist (adapters, not re-architecture); the family is Claude-adjacent yet the engine can't use
Claude to generate. Surfaced by the RAG gap analysis (2026-06-24, Tier 1).

## Q2 — Dependencies

M0 + M1 + M2 (providers feed grader/rewriter + the eval harness that proves parity). All `[x]`.
Independent of M8.

## Q3 — Definition of Done

See ROADMAP.md § M7 (5 bullets): Anthropic LLM adapter (M0/M1/answer run on it); Cohere/Voyage
embedder adapter; provider-agnostic selection helper + env config (OpenAI default); M2 parity
green per provider + provider-swap integration test; `/deps-audit` PASS + `pnpm -r` green +
CHANGELOG + `/review` READY_TO_MERGE.

## Q4 — Top 2 NEW risks

1. Provider capability/shape drift (token-usage, embedding dims, rate-limit semantics) →
   per-provider adapter behind the port + adapter tests + OpenAI baseline.
2. New external runtime deps (CVE/maintenance/breaking) → `/deps-audit` + pinned + thin adapters.

## Decisions captured

- Provider targets: **Anthropic (LLM) + Cohere/Voyage hosted embedder** (user choice 2026-06-24).
  Note: hosted embedder → no air-gapped story (deliberate trade vs the local/transformers.js option).
- No out-of-scope overlap (LangGraph / agentic / router items are orchestration, not providers).
