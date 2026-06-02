# `.claude/` Changelog

## [2026-06-02] — Adopted cycles-engine via Copy (self-contained)

Different from the symlink strategy used in `loopzero-tools/`, `loopscale-packs/`,
and `loopzero-sdk/`. User explicitly requested copy ("Quero que voce copie a
configuracao para o projeto nao quero Symlink"). Pattern mirrors `loopcode`:
helpers live in `.claude/scripts/`, skills in `.claude/skills/`, adapters in
`.claude/adapters/`.

### Initial state

No prior `.claude/` directory existed — clean adoption, no backup needed,
no halt-loop to preserve.

### Files copied from `/home/paulo/Projetos/cycles-engine/`

- **29 skills** → `.claude/skills/` (full engine catalog)
- **8 scripts + 3 schemas** → `.claude/scripts/`
  - `meta_improve.py`, `absorb_drift.py`, `check_layer_imports.py`,
    `check_xrefs.py`, `check_compaction_boundary.py`, `orchestrate_loop.py`,
    `session-catchup.py`, `load_context.py`, `attest-plan.sh`,
    `test_e2e_smoke.py`
  - `schemas/{adapter,drift_event,project}.v1.json`
- **6 hooks** → `.claude/hooks/`
  - `boundary-check.sh`, `validate-command.sh`, `post-edit-check.sh`,
    `stop-validation.sh`, `precompact-preserve.sh`, `userpromptsubmit-inject.sh`
- **24 rules** → `.claude/rules/` (core engine rules + `architecture.md` overlay)
- **3 commands** → `.claude/commands/`
- **Adapters** → `.claude/adapters/` (4 languages + 4 stacks + loop bridges)

### Generated via `cycles-init typescript`

- `project.yaml` (customized: 7 RAG layers + public_surface guard + 7
  domain keyword sets for `/review`)
- `settings.json` (TypeScript permission set; hook paths rewritten from
  `.claude/cycles-engine/core/hooks/` to `.claude/hooks/` for the copy layout)
- `rules/architecture.md` template
- `knowledge-base/{plans,discoveries,implementations,reviews,audits,adrs,references}/`

### Adaptations specific to the copy layout

- **`hooks/boundary-check.sh`** — path resolution extended to find the
  helper script and adapters in `.claude/scripts/` and `.claude/adapters/`
  (third fallback, before walking up to the engine repo). The hook is now
  self-contained: it works without `CYCLES_ENGINE_DIR` being set.
- **`skills/plan-auto-improve/scripts/run_auto_improve.py`** — replaced with
  the consumer-first variant (tries `.claude/scripts/` before `core/scripts/`).
- **`skills/discover-auto-improve/scripts/run_auto_improve.py`** — same
  consumer-first variant.

### `cycles-doctor` verdict

```
engine                 OK   /home/paulo/Projetos/cycles-engine
project.yaml           OK   schema valid
adapter (typescript)   OK   schema valid
hooks                  OK   5 event types wired
architecture.layers    OK   7 layers declared
knowledge_base         OK   7/7 canonical dirs present
references             OK   none declared
toolchain              WARN missing: prettier, eslint, vitest (per-workspace via npm)
rules                  OK   24 core + 25 overlay

Summary: 0 errors, 1 warnings.
```

The toolchain WARN is identical to `loopzero-sdk` and is expected for a
Node project where toolchain CLIs live under `node_modules/.bin` rather
than `$PATH`.

### Project.yaml customizations (RAG-shaped layers)

The `architecture.layers` map describes the PLANNED 7-stage pipeline
documented in `CLAUDE.md`. The repository is currently at boilerplate
(only `src/core/index.ts` + `src/index.ts` exist), but boundaries are
enforced from the first commit forward.

| Layer | Path | May import |
|---|---|---|
| `core` | `src/core/**` | (nothing — public contract surface) |
| `loaders` | `src/loaders/**` | core |
| `chunkers` | `src/chunkers/**` | core |
| `embedders` | `src/embedders/**` | core |
| `vectorstore` | `src/vectorstore/**` | core |
| `retrievers` | `src/retrievers/**` | core |
| `pipeline` | `src/pipeline/**` | core, loaders, chunkers, embedders, vectorstore, retrievers |

**Sibling protection** (declared but enforced by engine resolver only for
fully-qualified TS imports): `embedders/*` never imports another embedder,
`chunkers/*` never imports another chunker, `loaders/*` never imports
another loader, `vectorstore/*` never imports another vectorstore.

**Public surface guard**: `src/core/**` cannot import from any adapter
or `src/pipeline/**` — this protects the `looprag/contract` subpath
export from leaking implementation details.

`domains_extra` adds 7 keyword sets for `detect_domain` (used by `/review`):
core, loader, chunker, embedder, vectorstore, retriever, pipeline.

### Honest limitation (engine-wide, not adoption-specific)

`check_layer_imports.py` for TypeScript matches against import specs by
stripping the leading scope/dots and appending common extensions. **Relative
imports like `../embedders/openai` lose their source-file context** —
candidates become `embedders/openai.ts`, which doesn't match the layer
path `src/embedders/**`. As a result, sibling-cross-imports between
adapters via relative paths may pass silently.

This is a pre-existing engine limitation across all TS consumers
(loopzero-tools, loopscale-packs, loopzero-sdk). Mitigation: use TS path aliases
(`paths` in `tsconfig.json`) or fully-qualified package imports once
slices ship; relative imports inside the same layer are fine.

### Rollback (1 command)

```bash
cd /home/paulo/Projetos/getloopscale/rag-engine
rm -rf .claude
```

Removes the entire overlay. The project pre-adoption state had no `.claude/`.
