# Implementation — Salesforce connector (ROADMAP-v4 M3)
**Plan:** SHIPPABLE 100. **Result:** Salesforce connector shipped (config axis + internal refresh); full lane green without live creds.
## Key design
- **Config axis** (ADR-1): per-instance URL doesn't fit the shared OAuth material → `salesforce` in NON_OAUTH; credential `{refreshToken, instanceUrl, object, fields}`; the client self-refreshes (env creds). DRY tension (2nd refresh path) documented.
- **Raw fetch + SOQL, zero dep** (ADR-2); 401→re-refresh once; external_id = record Id; cursor = SystemModstamp (strict >, unquoted ISO literal).
## Review (adversarial) — disagreement protocol
- 0 BLOCKER/HIGH. MEDIUM cursor-injection: reviewer suggested QUOTING the cursor — **rejected** (SOQL datetimes are UNQUOTED; quoting breaks it). Correct fix: **validate** cursor is ISO-8601 before interpolation (`test_malformed_cursor_is_not_interpolated_into_soql`).
- Added object/field-name charset validation at the connect route (defense-in-depth) + `test_salesforce_connect_rejects_injection_in_object_or_fields_422`.
- Added sustained-401 (no-loop) + nested-object-field JSON tests.
## Evidence (100% functional, NO live creds)
- Unit: connector 4, client 9 (refresh/401/re-refresh/no-loop/injection-safe/nested/403/invalid_grant), descriptor 1.
- Wiring: worker-boot; contract 5 (encrypted/no-token, 422 instance_url, 422 injection, 403, 503). Sync 2. PG isolation 1 (real Postgres).
- Full suites: **api 1248 pass, core 723 pass**; typecheck 0; lint 0; /code-quality PASS.
