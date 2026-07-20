# LoopScale CD Pipeline — Ecosystem Playbook

> Portable runbook to give any LoopScale data-plane capability the pipeline **looprag** now
> runs. Reference implementation: `looprag @ v0.0.0-rc.86`. Every snippet below is live in
> this repo — copy the files, then swap `looprag` → your image/container name and the
> `LOOPKNOWLEDGE_*` env prefix.

## How the pipeline behaves

Two triggers, two distinct outcomes. Everything else is how to wire them.

```
develop  push  → SAST + Integration → build → GHCR :develop → deploy dev ✓ (updates the system)
tag v*   push  → build → GHCR :X.Y.Z :latest → SBOM + cosign sign → deploy: SKIPPED
```

The dev deploy is gated three ways before it counts as success:

1. **Version gate** — the running image's git-sha (OCI label) equals the deployed commit.
2. **Liveness** — `/v1/healthz` green.
3. **Readiness** — `/v1/healthz/ready` green (DB reachable).

A `v*` tag **never** touches the dev host — the future prod host is provisioned separately.

### Shared substrate (set up once for the whole org)

| Piece | What it is | Owner |
|---|---|---|
| **Build host** | A droplet running one self-hosted runner **per repo** (Docker + Compose). GitHub-hosted minutes are billing-blocked org-wide, so all CI runs here. | Org |
| **Dev host** | A droplet running the capability's Compose stack. May share the box with the local platform — deploys must not disrupt neighbours. | Per capability |
| **Reusable workflow** | `getloopscale/loop-runtime/.github/workflows/build-publish.yml@develop` — buildx + Trivy gate + SBOM/SLSA + keyless cosign. Each repo's `publish.yml` is a thin caller. | Org |
| **Registry** | GHCR (`ghcr.io/getloopscale/<image>`). Pushed with the run's `GITHUB_TOKEN`; the dev host pulls the same way. | Org |

Phases 1–7 are **per capability**. Phase 8 is the org-level upkeep of the shared pieces.

---

## Phase 1 — Register a self-hosted runner for the repo

Each repo gets its own repo-scoped runner named `loopscale-ci-<repo>`. GitHub only dispatches a
repo's jobs to its own runner, so the shared `[self-hosted, linux, x64]` labels never cross
repos.

```bash
# On your machine — mint a short-lived registration token
TOKEN=$(gh api --method POST repos/getloopscale/<repo>/actions/runners/registration-token --jq .token)

# On the build host, as the `runner` user (must be in the `docker` group)
ssh root@BUILD_HOST "RTOKEN='$TOKEN' bash -s" <<'EOF'
  VER=2.335.1
  DIR=/home/runner/actions-runner-<repo>
  sudo -u runner mkdir -p "$DIR" && cd "$DIR"
  sudo -u runner curl -fsSL -o r.tar.gz \
    "https://github.com/actions/runner/releases/download/v$VER/actions-runner-linux-x64-$VER.tar.gz"
  sudo -u runner tar xzf r.tar.gz
  sudo -u runner ./config.sh --unattended --replace \
    --url https://github.com/getloopscale/<repo> --token "$RTOKEN" \
    --name loopscale-ci-<repo> --labels self-hosted
  ./svc.sh install runner && ./svc.sh start   # systemd unit, runs as `runner`
EOF
```

**Verify:** `gh api repos/getloopscale/<repo>/actions/runners --jq '.runners[].status'` → `online`.
Copy the version + labels from an existing sibling runner so the fleet stays uniform.

---

## Phase 2 — Move CI onto the runner (and keep the workspace clean)

Point the test workflows at the self-hosted runner. Two non-obvious rules, both from the
Gotchas below:

- **Service ports must be ephemeral.** The runner host is shared, so a fixed `5432:5432`
  collides with a neighbour's Postgres. Map a random host port and resolve it at runtime.
- **Never run a job in a container.** A job-level `container:` runs *every* step — including
  `actions/checkout` — as root, leaving root-owned files in the shared `_work` that break
  the next job's checkout. Run the tool via `docker run` so checkout stays on the host.

```yaml
# .github/workflows/integration.yml — Postgres on an ephemeral port
runs-on: [self-hosted, linux, x64]
services:
  postgres:
    image: pgvector/pgvector:pg16
    ports: [ 5432 ]            # NOT 5432:5432 — random host port
steps:
  - uses: actions/checkout@<sha>
  - run: echo "PG_URI=postgres://postgres:postgres@localhost:${{ job.services.postgres.ports['5432'] }}/postgres" >> "$GITHUB_ENV"
```

```yaml
# .github/workflows/security-sast.yml — semgrep via docker run, NOT container:
runs-on: [self-hosted, linux, x64]
steps:
  - uses: actions/checkout@<sha>          # runs on host → runner-owned
  - run: |
      docker run --rm -v "$PWD:/src" semgrep/semgrep \
        semgrep scan --config p/typescript --config p/owasp-top-ten --error /src
```

**Also:** SHA-pin every `uses:` (semgrep's `github-actions-mutable-action-tag` rule enforces
it). Resolve a tag to its SHA with `gh api repos/actions/checkout/commits/v4 --jq .sha` and
comment the version.

---

## Phase 3 — `publish.yml`: build, push, and deploy in one workflow

A thin caller of the org reusable for the `image` job, plus a `deploy-dev` job that only
fires on `develop`. It is `needs: image` (not `workflow_run`) because the repo's default
branch is `main` and `workflow_run` only fires from the default branch.

```yaml
# .github/workflows/publish.yml
on:
  push: { branches: [develop], tags: ["v*"] }
  workflow_dispatch:
permissions: { contents: read, packages: write, id-token: write }
jobs:
  image:
    uses: getloopscale/loop-runtime/.github/workflows/build-publish.yml@develop
    with:
      image: <repo>
      dockerfile: ./packages/api/Dockerfile
      trivy: true
      sign:   ${{ startsWith(github.ref, 'refs/tags/v') }}   # release-only signing
      verify: ${{ startsWith(github.ref, 'refs/tags/v') }}
      runner: '["self-hosted","linux","x64"]'
    secrets:                                    # explicit, NOT `inherit` (semgrep rule)
      GOMOD_TOKEN: ${{ secrets.GOMOD_TOKEN }}
      DOCKERHUB_USERNAME: ${{ secrets.DOCKERHUB_USERNAME }}
      DOCKERHUB_TOKEN: ${{ secrets.DOCKERHUB_TOKEN }}

  deploy-dev:
    needs: image
    if: ${{ github.ref == 'refs/heads/develop' }}   # a tag build skips this
    runs-on: [self-hosted, linux, x64]
    permissions: { contents: read, packages: read }
    steps:
      - name: Configure SSH deploy key
        run: |
          install -m700 -d ~/.ssh
          printf '%s\n' "${{ secrets.DEV_SSH_KEY }}" > ~/.ssh/k; chmod 600 ~/.ssh/k
          ssh-keyscan -H "${{ vars.DEV_HOST }}" >> ~/.ssh/known_hosts 2>/dev/null || true
      - name: Provision runtime env  # stdin, never argv → secret not in process list
        run: |
          SHA='${{ github.sha }}'; BUILT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
          ssh -i ~/.ssh/k root@"${{ vars.DEV_HOST }}" 'cat > DEPLOY_DIR/.env' <<EOF
          OPENAI_API_KEY=${{ secrets.OPENAI_API_KEY }}
          POSTGRES_BIND=127.0.0.1
          POSTGRES_PORT=5433
          LOOPKNOWLEDGE_GIT_SHA=${SHA}
          LOOPKNOWLEDGE_VERSION=develop-${SHA:0:7}
          LOOPKNOWLEDGE_BUILD_TIME=${BUILT}
          EOF
      - name: Sync mirror, log into GHCR, deploy
        run: |
          ssh -i ~/.ssh/k root@"${{ vars.DEV_HOST }}" bash -s <<'REMOTE'
          set -euo pipefail; DIR=DEPLOY_DIR
          git config --global --add safe.directory "$DIR"      # root over a user-owned repo
          cd "$DIR"; git fetch -q origin develop; git reset --hard -q '${{ github.sha }}'
          echo '${{ secrets.GITHUB_TOKEN }}' | docker login ghcr.io -u '${{ github.actor }}' --password-stdin
          EXPECTED_SHA='${{ github.sha }}' bash scripts/deploy-dev.sh
          REMOTE
      - if: always()
        run: rm -f ~/.ssh/k
```

---

## Phase 4 — Deploy artifacts: the override + the gated script

Two files in the repo. The override runs api/worker from the registry image (built once)
instead of building on the box. The script pulls, restarts, and **proves the version
updated** before returning success.

```yaml
# docker-compose.deploy.yml — run from GHCR, inject build info
services:
  api:
    image: ghcr.io/getloopscale/<repo>:develop
    pull_policy: always
    environment:                              # surfaced by GET /v1/version
      LOOPKNOWLEDGE_GIT_SHA:    ${LOOPKNOWLEDGE_GIT_SHA:-unknown}
      LOOPKNOWLEDGE_VERSION:    ${LOOPKNOWLEDGE_VERSION:-dev}
      LOOPKNOWLEDGE_BUILD_TIME: ${LOOPKNOWLEDGE_BUILD_TIME:-unknown}
  worker:
    image: ghcr.io/getloopscale/<repo>:develop
    pull_policy: always
```

```bash
# scripts/deploy-dev.sh — version gate + health gate
set -euo pipefail
COMPOSE=(docker compose -f docker-compose.yaml -f docker-compose.deploy.yml)
cd "$(dirname "$0")/.."
"${COMPOSE[@]}" pull api worker
# --no-deps would orphan pgvector's network; bring all three up on one net.
# POSTGRES_PORT (in .env) keeps pgvector off :5432 so it can't collide.
"${COMPOSE[@]}" up -d pgvector api worker

# VERSION GATE — the running image's OCI revision label MUST equal the deployed commit.
# Catches a stale :develop pull or a container that never recreated.
EXPECTED_SHA="${EXPECTED_SHA:-$(git rev-parse HEAD)}"
RUNNING_SHA="$(docker inspect <repo>_api \
  --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')"
[ "$RUNNING_SHA" = "$EXPECTED_SHA" ] || { echo "FAIL: image $RUNNING_SHA != $EXPECTED_SHA" >&2; exit 1; }

# HEALTH GATE — liveness AND readiness (DB reachable) before success.
for _ in $(seq 1 30); do
  curl -fsS localhost:8787/v1/healthz >/dev/null && \
  curl -fsS localhost:8787/v1/healthz/ready >/dev/null && { echo "deploy ok"; exit 0; }
  sleep 2
done
echo "FAIL: liveness/readiness not green" >&2; exit 1
```

> **Why the OCI label, not `/v1/version`:** `/v1/version` reads the deploy-time `.env`, so it
> proves the container restarted — but a wrong *image* with a right `.env` would still pass.
> The `org.opencontainers.image.revision` label is stamped **into the image at build** by the
> reusable's metadata-action, so comparing it is airtight proof of *which code* is running.

---

## Phase 5 — Observability endpoints: version + two-tier health

Three tiny auth-exempt routes make the running system legible: *which commit*, *is it
alive*, *is its DB reachable*. Add each path to the auth-exempt and rate-exempt sets,
register it before the bearer middleware, and cover it in the OpenAPI contract test.

| Route | Role | Returns |
|---|---|---|
| `GET /v1/version` | Build info | `{name, version, git_sha, built_at, node}` from injected env |
| `GET /v1/healthz` | Liveness | `200 {status:'ok'}` — unconditional; the Docker `HEALTHCHECK` target. Never touches the DB. |
| `GET /v1/healthz/ready` | Readiness | `200 ready` / `503 not_ready` — probes the DB (`SELECT 1`, 2s `Promise.race` timeout) |

```ts
// composition root injects the probe from the pool (DIP; handler never imports `pg`):
const dbProbe = pool ? () => pool.query('SELECT 1').then(() => undefined) : undefined;
registerReadyzRoute(app, dbProbe);

// readiness handler — the timeout wraps the probe so a hung DB can't hang the probe
if (!dbProbe) return c.json({ status: 'ready', checks: { db: 'skipped' } }, 200);
try {
  await Promise.race([ dbProbe(),
    new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 2000)) ]);
  return c.json({ status: 'ready', checks: { db: 'ok' } }, 200);
} catch { return c.json({ status: 'not_ready', checks: { db: 'fail' } }, 503); }
```

Liveness stays DB-independent on purpose — a DB blip must not restart the process. Readiness
is what a load-balancer / k8s readinessProbe uses to stop routing.

---

## Phase 6 — Secrets & variables

Set once per repo. The deploy key is a dedicated ed25519 pair — public half on the dev host,
private half as a repo secret.

```bash
# dedicated deploy key
ssh-keygen -t ed25519 -N "" -C "<repo>-deploy-ci" -f ./deploy_key
ssh root@DEV_HOST "cat >> ~/.ssh/authorized_keys" < ./deploy_key.pub

# repo secrets + vars (value via stdin — never on the command line)
gh secret   set DEV_SSH_KEY    -R getloopscale/<repo> < ./deploy_key
printf '%s' "$OPENAI_KEY" | gh secret set OPENAI_API_KEY -R getloopscale/<repo>
gh variable set DEV_HOST -R getloopscale/<repo> --body "203.0.113.10"
```

| Name | Kind | Purpose |
|---|---|---|
| `DEV_SSH_KEY` | secret | Private deploy key — the runner SSHes to the dev host with it |
| `DEV_HOST` | variable | Dev host IP/DNS |
| `OPENAI_API_KEY` | secret | Runtime key the worker needs; written into the host `.env` at deploy |
| `GITHUB_TOKEN` | auto | Ephemeral — pushes to GHCR and pulls on the host; no PAT needed |

---

## Phase 7 — Cutting a release (human-gated)

A tag is the release. It must come from `main`, and the merge into `main` is the **only**
human gate — never auto-merged (Unbreakable Rule 4).

```bash
# 1. roll [Unreleased] → [vX.Y.Z] in CHANGELOG, commit on develop
# 2. open the release PR — a human reviews + merges
gh pr create --base main --head develop --title "release: vX.Y.Z" --body-file notes.md

# 3. AFTER merge — tag the merge commit; the tag push builds + signs the release image
git fetch origin main --tags
git tag -a vX.Y.Z origin/main -m "Release vX.Y.Z"   # tags a commit, does not mutate main
git push origin vX.Y.Z
gh release create vX.Y.Z --title vX.Y.Z --notes-file notes.md
```

The `v*` push runs `publish.yml` → `image` builds `:X.Y.Z` + `:latest` with SBOM + keyless
cosign; `deploy-dev` is **skipped** (ref isn't `develop`). Verify the dev host is untouched:
`/v1/version` still shows the previous develop sha.

---

## Phase 8 — Keep the shared substrate healthy (org-level, once)

Two fixes on the shared pieces every repo depends on. Do these once; they stop the whole
fleet's builds from breaking.

### a. Make the buildx cache non-fatal

The GitHub Actions cache (`type=gha`) intermittently returns `BlobNotFound` on export —
especially large `mode=max` exports on self-hosted runners. Cache is an optimization; its
failure must never fail a build.

```yaml
# getloopscale/loop-runtime/.github/workflows/build-publish.yml — both build steps
cache-to: type=gha,mode=max,ignore-error=true,scope=${{ inputs.image }}
```

### b. Bound the build host's disk

Fat images (native deps: sharp, onnxruntime, tesseract) plus buildkit cache fill the disk
within a few builds; a full disk fails `Set up job` with `No space left on device`. An
hourly prune keeps it bounded.

```cron
# /etc/cron.d/docker-prune (on the build host)
0 * * * * root /usr/bin/docker buildx prune -f --keep-storage=8GB >/dev/null 2>&1; /usr/bin/docker image prune -af >/dev/null 2>&1
```

---

## Gotchas — the failures behind these choices

Every non-obvious rule above traces to a real failure while building looprag's pipeline.

| Symptom | Cause | Fix |
|---|---|---|
| `insufficient permission … .git/objects` (checkout dies) | A `container:` job ran `checkout` as root, leaving root-owned `.git/*` in the shared `_work` | Run the tool via `docker run` (Phase 2). Emergency: `chown -R runner:runner _work` |
| `Bind for 0.0.0.0:5432 failed: port is already allocated` | Deploy recreated a pgvector that collided with a sibling on `:5432` | Pin the capability's pgvector to `POSTGRES_PORT` in the deploy `.env`; bring `pgvector` up in the same command |
| `getaddrinfo pgvector` (DB unresolvable) | A failed recreate detached pgvector from the compose network | Let compose own all three services together (not `--no-deps`); the named volume keeps DB data |
| `bash: scripts/deploy-dev.sh: No such file` (exit 127) | The script lives in the repo, not on the box yet | The *workflow* `git fetch` + `reset --hard $github.sha` **before** invoking the script (Phase 3) |
| A `develop`-only `workflow_run` deploy never fires | `workflow_run` only runs from the **default** branch (`main`) | Make deploy a `needs: image` job inside `publish.yml`, gated on the branch |
| Trivy blocks on 20 fixable HIGHs | Almost all in `npm`'s vendored deps, which the app (pnpm) never uses | `RUN rm -rf /usr/local/lib/node_modules/npm` in the runtime stage; `apk upgrade --no-cache`; bump pnpm; one irreducible finding → documented `.trivyignore` with a review date |
| Release build fails `BlobNotFound` / `No space left on device` | GHA cache flakiness on `mode=max` export; build host disk full | Phase 8: `ignore-error=true` on cache + hourly disk prune |

---

## Per-capability checklist

Copy this into each new repo's onboarding issue.

- [ ] **Runner** — `loopscale-ci-<repo>` registered & online on the build host
- [ ] **CI** — integration + SAST on `[self-hosted, linux, x64]`; Postgres on ephemeral port; SAST via `docker run`; every `uses:` SHA-pinned
- [ ] **publish.yml** — thin caller + `deploy-dev` job gated `if: github.ref == 'refs/heads/develop'`
- [ ] **Deploy files** — `docker-compose.deploy.yml` (registry image + build-info env) & `scripts/deploy-dev.sh` (version gate + health gate)
- [ ] **Endpoints** — `/v1/version`, `/v1/healthz`, `/v1/healthz/ready` wired, auth-exempt, in the OpenAPI contract
- [ ] **Secrets/vars** — `DEV_SSH_KEY`, `DEV_HOST`, `OPENAI_API_KEY`; deploy pubkey on the host
- [ ] **Dev host** — Compose stack present; capability's pgvector on a non-colliding `POSTGRES_PORT`
- [ ] **Proof** — push to develop → all green → `/v1/version` shows the pushed sha; tag → release image published, `deploy-dev` skipped, dev unchanged

---

*Source of truth: the workflows in `.github/`, the deploy files at the repo root, and the
endpoints in `packages/api/src/server/handlers/` — all live in this repo. The org-level
Phase-8 fixes are already applied in `getloopscale/loop-runtime`.*
