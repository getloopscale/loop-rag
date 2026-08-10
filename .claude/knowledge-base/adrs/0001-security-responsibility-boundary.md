# ADR 0001 — Security Responsibility Boundary (product vs. operator vs. deploy)

- **Status:** Accepted
- **Date:** 2026-06-17
- **Deciders:** project owner
- **Context source:** post-mortem of the loop-security-audit remediation cycle (`security-output/final_report.md`, released as `v0.0.0-rc.25`)

## Context

A static security audit produced 10 findings. The "fix everything" reflex
treated all 10 as equally the product's responsibility. On review — grounded in
how peer OSS projects cloned under `knowledge-base/references/` actually behave —
that framing is wrong. Findings fall into distinct ownership tiers, and the audit
tool itself flags noise (including its own environment limitations). Without an
explicit boundary, every future audit will over-scope work, inflate severity, and
burn cycles on linter noise in non-shipped tooling.

Evidence from peers (`knowledge-base/references/`):

- **SSRF on user-supplied URL fetch:** R2R has no explicit guard; AnythingLLM's
  `collector` fetches `processLink(link)` with no visible private-IP/SSRF check.
  LoopKnowledge already had `assertPublicUrlPinned` + DNS pinning — ahead of both.
- **Container non-root:** R2R runs as root (no `USER`); AnythingLLM drops to
  `USER anythingllm`. Genuinely split — it is a deploy-layer-shared default.

## Decision

Security findings are triaged into **three ownership tiers**. The tier — not the
tool's severity label — decides whether and how urgently we act.

### Tier 1 — Product responsibility (unambiguously ours, act on every finding)

The application owns it because no infra/deploy layer can substitute for it:

- **Request-origin-trust flaws** — SSRF, request forgery on any code path that
  fetches a caller-supplied URL/host (ingest, webhooks). The request leaves from
  inside our trusted network; only our code can validate the target.
- **Application authz / tenancy** — IDOR, missing per-tenant checks, auth bypass.
- **Injection / deserialization / crypto misuse** in our own code.
- **Dependency CVEs** — patching shipped runtime deps is non-delegable maintainer
  hygiene (Dependabot/Renovate-class work).
- **Secret handling in code/VCS** — committed secrets, secrets in logs.

### Tier 2 — Shared defaults (good to ship, but the deploy layer co-owns)

We pick the safer default and document the operator's part; we do NOT treat these
as release blockers:

- **Container hardening** — non-root `USER`, healthcheck, digest pinning. A
  competent k8s `securityContext` / Pod Security Standard also enforces these.
- **Dev-convenience config** — `docker-compose.yaml` default creds, port binding.
  Weak defaults in a *dev* compose are industry-norm; the meaningful control is
  not exposing them on the network (loopback bind) + clear "production must
  override" docs.

### Tier 3 — Maturity / process / internal tooling (polish, not exposure)

Improve opportunistically; never block a release or inflate severity:

- **CI maturity** — adding SAST/secret-scanning to CI raises the bar but is not
  a vulnerability in the product.
- **Non-shipped tooling** — findings in `.claude/` skill scripts, test fixtures
  (partial-path subprocess, hardcoded `/tmp`). These never reach users; default
  linter rules (bandit B6xx/B1xx) fire on legitimate code. Accept-risk is the
  default unless a concrete exploit path exists.

### Operating rules

1. **Severity is re-derived per tier.** A Tier-3 "MEDIUM" from a generic tool is
   downgraded unless a real exploit path is shown. The tool's label is an input,
   not the verdict.
2. **Audit-environment artifacts are not findings.** If a check fires because the
   audit sandbox lacks a binary (e.g. "no TS SAST ran" because semgrep was
   absent), it is recorded as a coverage gap, not a product vulnerability.
3. **Only Tier 1 blocks a release.** Tier 2/3 ship as backlog items with a note.
4. **Compare against peers before escalating.** If well-known peers in
   `references/` don't own it in-code, default to Tier 2/3 unless we have a
   product-specific reason to do better.

## Consequences

**Positive:** future audits scope fast and honestly; reviewers and the owner
share a vocabulary for "is this ours?"; no more cycles burned on linter noise in
dev tooling; severity stops being dictated by tool defaults.

**Negative / risks:** the tiering is a heuristic — a genuinely dangerous issue
mislabeled Tier 2/3 could be under-prioritized. Mitigation: Tier assignment is
explicit in each audit report and reviewable; "request-origin-trust" and authz
are pinned to Tier 1 precisely because they are the most commonly under-weighted.

**Follow-ups (Tier 1 still open, tracked as backlog):**

- Per-tenant authz (`assertCallerOwns`) — `r4-api-documents-tenancy-and-authz`.
- TLS-SNI correctness in DNS pinning (`url-safety.ts` rewrites `URL.hostname` to
  the pinned IP, breaking HTTPS cert validation) — pre-existing, Tier 1-adjacent.

## References

- Remediation cycle: `knowledge-base/plans/security-audit-remediation-plan.md`,
  `knowledge-base/reviews/security-audit-remediation-review-2026-06-17.md`,
  `knowledge-base/releases/v0.0.0-rc.25-release.md`.
- Audit: `security-output/final_report.md`.
- Peer evidence: `knowledge-base/references/{r2r,anythingllm}`.
