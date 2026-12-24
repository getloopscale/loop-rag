# Workflows — looprag

| Workflow | What it catches |
|---|---|
| `actionlint` | workflow with invalid YAML, which **does not fail, it just does not run** |
| `pr` | pull request tier: build, lint, typecheck and unit tests of the affected packages (up to three jobs), hygiene, gitleaks, actionlint; one `PR gate` check |
| `ci` | lint, typecheck, unit and contract suites of every package (three jobs), dependency integrity, packaging smoke; runs only as the `gate` of `publish` |
| `integration` | real pgvector + `test:integration` |
| `security-sast` | semgrep (code) + gitleaks (secrets) |
| `publish` | build · sign · publish · deploy to dev; the image waits for `ci` |

## Declared absence: `eval`

CM3 of `ROADMAP_CICD.md` promised a **real** `eval` here, and rightly so: unlike
`loopmcp`, `looprag` **is** an AI product, with probabilistic output, so an
evaluation gate would not be a no-op.

**It was not delivered.** Recording that is the rule CM0 itself set:

> The bar stops being "7 workflows" and becomes "the 7 **applicable** ones, with every
> omission **declared in writing**".

A workflow that is absent and undeclared is worse than absent: whoever reads the list assumes
coverage that does not exist. `loopstore` honoured that rule with three declared
absences; this file closes the same gap here.

**What is missing, concretely:** a set of questions with expected answers,
an agreed quality threshold, and the decision to run against a real provider (cost
per run) or a recorded fixture (cheap, but measures less). None of those three things
has been decided, and that is why the gate does not exist, not because it was forgotten.

**Trigger:** before any claim about the quality of RAG answers, or on the
first change that touches the retrieval/generation chain.
