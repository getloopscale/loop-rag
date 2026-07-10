# Review: v4-salesforce-connector (ROADMAP-v4 M3)
**Date:** 2026-07-10 · **Verdict:** READY_TO_MERGE
**Findings:** 0 BLOCKER, 0 HIGH, 3 MEDIUM (fixed), 3 LOW (fixed/accepted)
## Disagreement protocol — verified
| # | Sev | Finding | Resolution |
|---|---|---|---|
| F1 | MEDIUM | cursor SOQL injection — reviewer said "quote the cursor" | Reviewer WRONG (SOQL datetimes are UNQUOTED; quoting breaks the query). Correct fix: VALIDATE cursor is ISO-8601 before interpolation + test. |
| F2 | MEDIUM | sustained-401 untested | FIXED — `test_sustained_401_after_refresh_throws_no_loop`. |
| F3 | LOW | field/object name SOQL injection (admin-only) | FIXED — charset validation at connect route + 422 test. |
| F4 | LOW | nested-object field untested | FIXED — `test_getRecordText_json_stringifies_nested_object_field`. |
## Agreed correct
Token refresh POST correct; SOQL URL-encoded; cursor strict > (no boundary re-ingest); 401 re-refresh no-loop; ADR-1 well-reasoned; security tight (encrypted/never-echoed/503/rag:write); no token logging.
## Gates: api 1248, core 723; typecheck 0; lint 0; PG isolation real Postgres; /code-quality PASS.
## Handoff: READY_TO_MERGE. Zero live Salesforce creds required.
