---
slug: rag-sdk-mcp-surface-parity
date: 2026-07-11
generated_by: roadmap-feature
questions_answered: 4
milestone_id: M21
status: completed
out_of_scope_overlap: none (out-of-scope is about agentic/multi-hop orchestration + LangGraph — no overlap with SDK/MCP surface exposure)
---

# Feature grill: rag-sdk-mcp-surface-parity

### Q1/4: What is this feature and why NOW?

**Question:** What is this feature and why is it being added now?

**User answer (scope confirmed via AskUserQuestion — "Paridade RAG total no SDK+MCP"):** Expose 100% of the theo-rag RAG capability across the two **programmatic** product surfaces this repo owns — the SDK (`@usetheo/rag-sdk`) and the MCP server (`@usetheo/rag-mcp`). Headline gap: the **connectors platform (12 providers — Dropbox/Gmail/GitHub/Salesforce/Box/Zendesk/Google Drive/Notion/Microsoft 365/S3/Web/Slack)** exists ONLY at the raw HTTP API (`/v1/connectors/*`, 2nd-largest API surface) and is reachable via **zero** SDK/MCP/UI surfaces. Plus theo-rag-owned secondary gaps: MCP has no `analytics` tool; the SDK document surface must fully cover the API lifecycle (url/file ingest, chunks, elements, retry). **Why now:** the dogfood total-program surface audit (2026-07-11) empirically proved the connectors are stranded — a built, shipped platform (ROADMAP-v4 M0–M5 / this repo's M12–M18 connector milestones) with no way for an SDK user or MCP agent to connect a source. Issues filed: theo-rag #97, theo-cloud #191.

### Q2/4: Dependencies (which milestones must be [x])?

**User answer:** All milestones M0–M20 are `[x]`. Hard deps: **M12** (the Connector foundation — vault, OAuth refresh, sync worker, `Connector` port that this milestone wraps) and the connector-catalogue milestones it generalized to (M13–M18). Formal dependency: **M12** (the API surface being exposed) + **M20** (most-recent shipped, keeps ordering). The SDK/MCP resource shapes already exist for the other groups, so this is additive.

### Q3/4: Verifiable Definition of Done

**User answer:** see the DoD bullets written into the M21 block — SDK `connectors` resource, MCP connector + analytics tools, SDK document-lifecycle parity, dogfood parity via `ctx.sdk`/`ctx.mcp`, secrets-never-echoed, cross-repo companion referenced.

### Q4/4: Top NEW risks

**User answer:** (1) **Credential leakage** — connect flows carry OAuth `refresh_token`s; the SDK/MCP surface must pass them through without ever logging/echoing them (the vault is server-side; the client is a conduit). (2) **12-provider surface breadth** — a single generic `connect(provider, …)` vs per-provider typed params; over-generic risks a leaky API, over-specific risks 12× duplication — mitigate with one typed `connect` + a provider descriptor. (3) **Cross-repo drift** — SDK/MCP parity is proven here via dogfood, but the UI half (dashboard + BFF, theo-cloud #191) is a separate roadmap and could lag; tracked explicitly, not silently coupled.
