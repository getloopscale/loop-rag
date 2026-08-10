# Graph-table row-count baseline — 2026-07-26 (ROADMAP-v9 M2, ADR 0009)

Captured by plan `v9-m2-graphrag-excision` task T3.3, before the milestone merges.

## Why this file exists

ADR 0009 § Deferred records that the six `graph_*` tables are **NOT dropped** by this
milestone. `graph_entities` and `graph_edges` carry the OKF wiki's rows commingled with
GraphRAG's, and the wiki owns no tables of its own, so a DROP would silently kill the
wiki link graph (the failure is swallowed non-fatally at
`worker-stage-executor.ts:317-319`). The DROP is deferred to the wiki-owned-store slice.

These counts are that slice's **baseline**: they answer "how much data are we deferring
a decision about?" and they establish the wiki-versus-GraphRAG split in the surviving
rows via the `type` breakdown.

## Counts

Measured against the local development Postgres
(`docker compose` service `pgvector`, container `looprag_pgvector`, database `looprag`)
on 2026-07-26:

| Table | Rows |
|---|---|
| `graph_entities` | 0 |
| `graph_edges` | 0 |
| `graph_communities` | 0 |
| `graph_community_members` | 0 |
| `graph_community_reports` | 0 |
| `graph_extraction_cache` | 0 |

`graph_entities` breakdown by `type`: **no rows, so no breakdown**. There is nothing to
split between `type='wiki_page'` (wiki-written) and any other value (GraphRAG-written).

Reproduce:

```sh
docker exec looprag_pgvector psql -U looprag -d looprag -At -c \
  "SELECT count(*) FROM graph_entities"        # repeat per table
docker exec looprag_pgvector psql -U looprag -d looprag -At -F'|' -c \
  "SELECT COALESCE(type,'<null>'), count(*) FROM graph_entities GROUP BY 1 ORDER BY 2 DESC"
```

## What these numbers do NOT tell you (read this before acting on them)

**These are development-environment counts, and the environment is empty.** Six zeros
here are the expected state of a clean local database — they are **not** evidence that
production holds no graph rows, and they MUST NOT be cited as such.

The open question is `## Unresolved Questions` Q3 of the executing plan: *do any
deployments hold GraphRAG-extracted rows (`type != 'wiki_page'`) in `graph_entities` /
`graph_edges`?* That is unanswerable from this repository. It requires a production row
count filtered by `type`, and taking it is a **pre-condition of the deferred DROP
slice** — not something this milestone claims to have settled.

Recording a fabricated or over-generalised zero would be worse than recording the gap
(Unbreakable Rule 3). The gap is: **production counts are outstanding.**

## References

- ADR: `.claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md` (§ Deferred)
- Plan: `.claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md` (D4, R2, Q3, T3.3)
