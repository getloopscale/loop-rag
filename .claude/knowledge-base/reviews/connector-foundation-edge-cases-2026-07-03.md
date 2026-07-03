# Discover Edge Case Review — connector-foundation

Date: 2026-07-03
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/connector-foundation-plan.md
Research questions analyzed: 7
Edge cases found: 4 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 2)

All 17 cited reference paths verified to exist on disk (nango ×12, composio ×3, superglue ×2). No fabricated citation → no MUST-FIX.

## MUST FIX

(none — every cited path resolves; the plan explicitly scopes each reference's role and the boundary keystone)

## SHOULD TEST

### EC-1: Nango's boundary is a MULTI-SERVICE split (server + orchestrator + runner + jobs); looprag is ONE data-plane service behind an edge — the mapping must not be copied verbatim
- **Affected question:** Q7
- **Family:** Interpretation
- **Scenario:** Nango splits control/data across 4+ deployable services (server, scheduler, orchestrator, runner, jobs). looprag is a single data-plane capability behind the LoopScale edge; loop-console is the control plane. If the blueprint copies Nango's 4-service split literally it over-engineers M12.
- **Suggested halt-loop checkpoint:** "In Q7, state the MAPPING: Nango `server` (control plane) ≈ loop-console/edge; Nango `runner`+`jobs` (data plane) ≈ looprag's sync execution. looprag does NOT adopt Nango's Orchestrator/Temporal-style engine in v1 — the existing pg-boss queue is the scheduler primitive (Rule 9 / parsimony)."

### EC-2: Composio stores credentials BACKEND-ONLY — a strong boundary signal, but Composio is a SaaS; looprag's 'edge' is its OWN loop-console, not a 3rd-party backend
- **Affected question:** Q7
- **Family:** Interpretation
- **Scenario:** Composio's "creds live on the backend, SDK is thin" is used as boundary evidence — but Composio's backend is a closed SaaS. looprag+loop-console are both ours, so "creds at the control plane" means our loop-console, not delegating to a vendor. The blueprint must not conclude "use a 3rd-party vault."
- **Suggested halt-loop checkpoint:** "In Q7, note Composio corroborates WHERE creds live (control plane, not the sync runtime), NOT that looprag should outsource vaulting. The vault is ours (loop-console OR looprag data plane with encrypt-at-rest — the ADR decides)."

## DOCUMENT

### EC-3: Nango uses AWS KMS envelope encryption; looprag has no AWS KMS dependency and targets pg/pgvector — the vaulting choice is a deliberate divergence
- **Accepted risk:** Q6 will show Nango's AES-256-GCM + AWS KMS DEK envelope. looprag's stack is TS/pnpm/Postgres with no AWS KMS. The blueprint should note the divergence (v1 likely uses libsodium/node:crypto AES-GCM with a key from env/secret, KMS-envelope deferred) and let the boundary ADR + Q3 (Superglue's lighter model) inform the minimal-viable vault. Not a defect — a documented stack choice.

### EC-4: Google's OAuth `access_type=offline` + `prompt=consent` is what yields a refresh_token — easy to miss, breaks long-lived sync if omitted
- **Accepted risk:** Q4 will surface (from Nango's `providers.yaml:8860`) that Google only returns a refresh_token when the authorize URL includes `access_type=offline` and (for re-consent) `prompt=consent`. The blueprint MUST call this out explicitly — without it, a connector's token expires in ~1h and every re-sync fails. Document as a load-bearing Drive-adapter detail.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q4 | 1 | 0 | 0 | 1 (EC-4) |
| Q6 | 1 | 0 | 0 | 1 (EC-3) |
| Q7 | 2 | 0 | 2 (EC-1, EC-2) | 0 |

**Verdict:** DISCOVERY PLAN OK — no MUST-FIX. The 2 SHOULD-TEST items (Nango-multi-service-vs-looprag-single-service mapping; Composio-backend-is-SaaS caveat) are Q7 halt-loop guards folded into `/discover-execute`; the 2 DOCUMENT notes (KMS divergence, Google offline/consent) are load-bearing blueprint details. Proceeds to `/discover-execute`.
