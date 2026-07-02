# Review — ROADMAP-edge-integration.md (looprag → LoopScale edge, Level 2 Model B)

**Date:** 2026-07-01
**Target:** a strategic ROADMAP document (not a code implementation) — `/review` adapted to a
document review: 4 specialist agents verifying the roadmap against the REAL reference files
(loopmem, loop-console, loopscale-workspace, loopscale-data README + CLAUDE.md).
**Reviewers:** pattern-fidelity · security/invariants · sequencing/dependencies · DoD-rigor/cross-repo

## Verdict matrix (initial → after absorption)

| Reviewer | Initial | BLOCKER | HIGH | After absorption |
|---|---|---|---|---|
| pattern-fidelity | FAITHFUL_TO_PATTERN | 0 | 0 (3 MED) | FAITHFUL |
| security / invariants | NEEDS_FIXES | 1 | 1 (3 MED) | INVARIANTS_CLOSED |
| sequencing / deps | NEEDS_FIXES | 0 | 4 | SEQUENCING_SOUND |
| DoD-rigor / cross-repo | NEEDS_FIXES | 0 | 1 (accuracy CLEAN) | DOD_RIGOROUS |

**Strongest result:** zero fabricated paths — every cited reference file + API signature verified
against source (in E4's case, the roadmap was MORE accurate than the reference doc: it used the real
5-arg `NewForwardAuthHandler`, not the doc's stale 4-arg form).

## Findings absorbed (fixed into v1.1, not documented-away)

| Finding | Sev | Action |
|---|---|---|
| **B1 (security)** — E1 did not enumerate EVERY data route: **webhooks** (`/v1/webhook_endpoints` — ZERO authz today, SSRF/exfil surface), **answers-stream**, **documents-content** (`PUT /file` is a write) omitted | BLOCKER | **FIXED** — E1 now lists all 12 `app.ts` registrations; webhooks gated (closes a real open hole); a router-enumerating completeness test promoted to a DoD checkbox (fails on any ungated `/v1/*`). |
| **H1 (security)** — role×scope axes unreconciled; minted-key role unspecified → in-tenant escalation to `/v1/api_keys` mint / `/v1/members` | HIGH | **FIXED** — E2 pins the minted key to role `member` (never satisfies `requireRole('admin')`); E1 states the guard-composition rule (admin surfaces stay role-gated, analytics NOT downgraded) + a member-key-403-on-admin test. |
| **H2 (sequencing)** — flip tooling rejects `E`-prefix + only matches `###` (a pre-existing latent bug — `##` never matched; M8/M9 were flipped by manual Edit); SKILL hardcodes `--roadmap ROADMAP.md` | HIGH | **FIXED** — documented in the header + How-to-drive: flip is manual literal Edit (as M8/M9 were), OR patch the script first (id-regex `^[EM]\d+$`, header `#{2,3}`, thread `--roadmap`). |
| **H3 (sequencing/security)** — E3 orphan; E8/E5 didn't depend on it → proof could pass with fail-closed unhardened | HIGH | **FIXED** — E5 and E8 now depend on E3; E8 adds a direct-to-service-no-key→401 case proving E3 under the edge. |
| **H4 (sequencing)** — E6 (exposes write/delete MCP tools) dep E4 only, not E1 → edge-exposed writes without per-verb (the #77 gap) | HIGH | **FIXED** — E6 (and E7) now depend on E1. |
| **H5 (dod/cross-repo)** — "drive siblings from looprag's `.claude`" conflicts with siblings' own methodology + separate git + single-repo cycle-release | HIGH | **FIXED** — added a "Repo ownership" section: E4/E6/E7/E8 are loop-console-native, E5/E9 loopscale-workspace-native, tracked HERE as external deps (loopmem precedent). DoDs name the sibling's green command + review token. |
| **M1 (pattern)** — E5 edge priority unassigned (promptly=90 collides); port `<port>` | MEDIUM | **FIXED** — E5 pins priority 92 (non-colliding) + port 18082 + `trustForwardHeader: false`. |
| **M2 (pattern)** — E6 "via the unified edge" wrong: MCP goes through the separate MCP gateway (`loopmcp` `/mcp/*` → `/internal/authz/mcp-resolve`), + omits the `looprag-mcp` HTTP/TLS listener | MEDIUM | **FIXED** — E6 reworded to 3 deliverables (binding + gateway upstream + streamable-HTTP/dev-TLS listener). |
| **M3 (pattern)** — E8 `looprag-host` (host.docker.internal) breaks hermetic; real stack uses container upstreams | MEDIUM | **FIXED** — E8 now a `rag` container (`http://rag:8080`) + pg/seed; build from a pinned source ref (not floating GHCR `:develop`). |
| **M4 (security)** — analytics listed `rag:read` but is `requireRole('admin')`; additive vs replace unspecified | MEDIUM | **FIXED** — E1 guard-composition rule: analytics stays admin-only, no downgrade. |
| **M6 (security)** — E8 didn't prove the per-verb wall e2e | MEDIUM | **FIXED** — E8 adds a minted-`rag:read`→403-on-write-through-Traefik case. |
| **M7 (sequencing)** — E10 (integrated claim) dep E8 only; needs live dogfood evidence | MEDIUM | **FIXED** — E10 now depends on E9. |
| **M8 (sequencing)** — E8 cross-repo build ref unspecified (GHCR lag) | MEDIUM | **FIXED** — E8 pins the looprag build ref. |
| **M9 (dod)** — cross-repo "review green" vaguer than READY_TO_MERGE | MEDIUM | **FIXED** — cross-repo DoDs name `go test ./...`/`go vet` + `/review` = READY_TO_MERGE. |
| **LOW** — E0 backfill const, E3 "add+prove" wording, E4 refuse-to-start test, E5 trustForwardHeader, critical-path prose (E1 parallel not before) | LOW | **ALL FIXED** in v1.1. |

## Positive (verified against source)

- E0 `SCOPE_IMPLIES = {rag:platform-admin → [rag:admin]}` mirrors `loopmem/scope-hierarchy.ts:17` exactly (platform-admin ⊇ admin ONLY).
- E4 broker least-privilege (`intersect(want, allowed)`) + AdminClient/Client structural split + the 5-arg `NewForwardAuthHandler` all verified against `loop-console/loop-console/internal/{loopmem,routes}/*`.
- Primary sequence E1-before-E5/E8 correctly refuses the #77 "edge without per-verb" window; DAG acyclic.
- Cross-repo accuracy CLEAN — no fabricated paths.

## Verdict: READY_TO_DRIVE

All BLOCKER + HIGH findings absorbed into v1.1 (code-level roadmap edits, not deferrals). The roadmap
is faithful to the reference pattern, closes all 6 invariants as written, has an acyclic buildable
DAG with the security-critical ordering (per-verb before edge, fail-closed before exposure, proof
gated on both), and rigorous verifiable DoDs on the security-critical trio (E1/E2/E8). The cross-repo
execution model is now coherent (sibling-native + tracked-as-dep). Ready to start E0.
