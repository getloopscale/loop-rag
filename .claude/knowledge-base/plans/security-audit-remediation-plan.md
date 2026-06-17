---
slug: security-audit-remediation
created_at: 2026-06-17
goal: Remediate all actionable findings from security-output/final_report.md until /review returns READY_TO_MERGE
---

# Plan — Security Audit Remediation

Source of findings: `security-output/final_report.md` (loop-security-audit, 2026-06-17).

## Goal

Fix every actionable finding from the static security audit, with TDD where code
changes, then reach `READY_TO_MERGE` via `/review`.

## Coverage Matrix (finding → task)

| Finding | Sev | Task | Type |
|---|---|---|---|
| #1 SSRF via redirect (`url-safety.ts:140`) | HIGH | T1 | code (TDD) |
| #7 Container runs as root (`Dockerfile:14`) | MED | T2 | infra |
| #8 Base image mutable tag + no HEALTHCHECK | LOW | T2 | infra |
| #9 Compose weak default creds + 5432 + no TLS | MED | T3 | infra |
| #5 hono < 4.12.25 | MED | T4 | deps |
| #6 esbuild < 0.28.1 | LOW | T4 | deps |
| #2 No TS security SAST in CI | MED | T5 | CI/tooling |
| #3 Subprocess partial path (internal tooling) | LOW | T6 | code |
| #4 Test fixtures hardcoded /tmp (test hygiene) | INFO | T6 | test |
| secret: live OpenAI key in local .env | LOW | — | no action (gitignored, correct) |

## Tasks

### T1 — Fix SSRF-via-redirect (HIGH) [code, TDD]

**File:** `packages/api/src/server/lib/url-safety.ts` (`fetchWithPinnedDns`).

**Why this step:** the function pins DNS on the first request but uses native
`fetch` default `redirect:'follow'`, so a 3xx to an internal host bypasses the
guard. The webhook sender already mitigates this with `redirect:'manual'`.

**Fix:** set `redirect:'manual'`; on a 3xx, resolve the `Location` and re-run
`assertPublicUrlPinned` on it (bounded to `MAX_REDIRECTS=5`); reject when the
redirect target is private; thread the `DnsResolver` through so the handler's
resolver is reused.

**TDD (RED first):**
- `test`: follows one public→public redirect and returns the final 200.
- `test`: redirect whose `Location` resolves to a private IP → throws `UrlSafetyError`.
- `test`: redirect to a private IP-literal (`http://169.254.169.254/`) → throws.
- `test`: more than `MAX_REDIRECTS` hops → throws `UrlSafetyError('too_many_redirects')`.
- `test`: 3xx with no `Location` header returns the response unchanged.
- Existing 200/no-redirect tests stay green.

**Acceptance:** `vitest run` green; a redirect to `169.254.169.254` is rejected.

### T2 — Dockerfile hardening (MED+LOW) [infra]

`packages/api/Dockerfile`: add `USER node` before CMD in runtime stage; add a
`HEALTHCHECK` hitting `/v1/healthz`; pin base image by digest comment guidance.

### T3 — docker-compose hardening (MED) [infra]

`docker-compose.yaml`: drop the `therag` password default (require operator to
set `POSTGRES_PASSWORD`), bind published Postgres port to `127.0.0.1`, and add a
note / default `sslmode=require` guidance on the conn string.

### T4 — Dependency upgrades (MED+LOW) [deps]

`pnpm up hono@^4.12.25`; refresh esbuild to ≥0.28.1; re-run `pnpm audit`.

### T5 — TS security SAST in CI (MED) [tooling]

Add a security-focused eslint config / CI step (eslint-plugin-security or a
semgrep CI job) so the TS surface gets automated SAST. Documented as guidance if
the binary is unavailable in this env.

### T6 — Low/info hygiene [code/test]

`shutil.which` for partial-path subprocess in release scripts; replace hardcoded
`/tmp`/`mktemp` in test fixtures with `tempfile.mkdtemp`.

## Test Plan

- Unit: new `fetchWithPinnedDns` redirect tests (T1).
- `pnpm --filter @usetheo/rag-api test` green after T1.
- `pnpm audit` clean (or only LOW) after T4.
- Manual diff review of infra files (T2, T3).

## Risks

- Threading the resolver through `fetchWithPinnedDns` changes its signature —
  callers in `documents.ts` must pass `deps.dnsResolver`.
- Upgrading hono could introduce a minor behavior change — covered by the
  contract test suite.

## Order

T1 (HIGH, code) → T4 (deps) → T2 + T3 (infra) → T5 → T6.
