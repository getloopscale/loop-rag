# Edge Case Review — m1-document-content

Date: 2026-06-10
Tasks analyzed: 3
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 1)

## SHOULD TEST

### EC-1: GET /content on doc with metadata but no raw_content key
- **Affected task:** T1.1
- **Suggested test:** `test_get_content_doc_exists_but_no_raw_content` — Create a doc via POST /raw (which sets raw_content), then manually check that `metadata.raw_content` is actually a string. Also test that a doc with empty `metadata` (pre-file-upload legacy docs) returns 404 with `{error: 'content_not_available'}`.

### EC-2: GET /summary on doc with very large raw_content
- **Affected task:** T1.1
- **Suggested test:** `test_get_summary_large_content_truncated` — If raw_content is 10 MiB, the LLM prompt would exceed token limits. The summary handler should truncate to a reasonable size (e.g., first 50K chars) before passing to pipeline.answer. Verify the handler doesn't crash on large content.

## DOCUMENT

### EC-3: Summary response varies per LLM call (non-deterministic)
- **Accepted risk:** LLM-generated summaries are inherently non-deterministic. Two calls to GET /summary for the same doc may return different text. This is acceptable for a BETA feature (Ragie also marks summary as BETA). Caching deferred per ADR D2.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 3 | 0 | 2 | 1 |
| T1.2 | 0 | 0 | 0 | 0 |
| T2.1 | 0 | 0 | 0 | 0 |

**Verdict:** PLAN OK — no MUST FIX items. EC-1 and EC-2 absorbed as test cases in T2.1.
