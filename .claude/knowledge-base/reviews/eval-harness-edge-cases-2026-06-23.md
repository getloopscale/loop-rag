# Edge Case Review — eval-harness (M2)

Date: 2026-06-23
Tasks analyzed: 3 (T1.1, T2.1, T3.1)
Edge cases found: 4 (MUST FIX: 1, SHOULD TEST: 1, DOCUMENT: 2)

## MUST FIX

### EC-1: `mean([])` produces `NaN` in the report when a config has zero scored cases
- **Affected task:** T2.1
- **Family:** State
- **Scenario:** When ALL cases error for a config (every `retrieve` throws), or the dataset is empty, `recalls`/`mrrs` are empty arrays. A naive `mean(arr) = arr.reduce((a,b)=>a+b,0)/arr.length` yields `0/0 = NaN`. `NaN` then serializes to `null` in JSON (or `NaN` in console) and silently corrupts the comparison report.
- **Impact:** a config that fully failed reports `NaN`/`null` metrics instead of an honest `0` + `errored=N`; downstream comparisons (`corrective >= baseline`) throw or mislead.
- **Suggested fix:** guard the mean: `const mean = (a: number[]) => a.length === 0 ? 0 : a.reduce((x,y)=>x+y,0)/a.length;`. Add the all-errored test (EC-3 below covers it).

## SHOULD TEST

### EC-2: `recallAtK` with duplicate retrieved ids + k boundary (k ≤ 0)
- **Affected task:** T1.1
- **Suggested test:** `test_recall_at_k_dedupes_and_k_floor()` — `recallAtK(['a','a','b'], ['a','b'], 2)` counts each gold once (top-2 set `{a}` → only `a` in gold within k → 0.5, NOT inflated by the duplicate `a`); and `recallAtK(['a'], ['a'], 0)` → 0 (k=0 → empty top-k). Asserts dedup via Set + k-floor behavior.

## DOCUMENT

### EC-3: the fixture comparison is a HARNESS demonstration, not proof that real `corrective` improves answers
- **Affected task:** T3.1
- **Accepted risk:** the stub configs in `run-fixtures.ts` are rigged (`corrective.retrieve` returns the gold chunks; `baseline.retrieve` misses them), so `corrective.recall_at_k >= baseline` holds **by construction**. This proves the harness can DETECT and REPORT a recall difference + the metric math is correct — it does NOT prove the real corrective pipeline improves real answers (that needs the live mode against a labeled corpus, deferred). The runner output + the smoke test name/comment MUST say "demonstration over rigged fixtures, not a production quality measurement" (Unbreakable Rule 3 — honesty). Already covered by the plan's Drawbacks ("tiny fixture not representative" + "live eval deferred"); reinforced here so the label is explicit in code.

### EC-4: a case with empty `gold_chunk_ids`
- **Affected task:** T1.1
- **Accepted risk:** `recallAtK(retrieved, [], k)` returns 0 (the empty-gold guard). A case with no gold label is meaningless for recall; the fixture MUST give every case ≥ 1 gold id. Documented; not worth a runtime guard (the fixture is committed + controlled).

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 2 | 0 | 1 (EC-2) | 1 (EC-4) |
| T2.1 | 1 | 1 (EC-1) | 0 | 0 |
| T3.1 | 1 | 0 | 0 | 1 (EC-3) |

**Verdict:** PLAN NEEDS ADJUSTMENT (1 MUST FIX — absorbed into v1.1 below)
