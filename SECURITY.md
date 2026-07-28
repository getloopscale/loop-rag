# Security Policy

## Supported versions

LoopScale Rag is **pre-release**. Security fixes land on the latest published version only; there are
no maintained backport branches yet. That will change when the project cuts `v1.0.0`.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it through GitHub's private vulnerability reporting on this repository
(**Security → Report a vulnerability**), which opens a channel visible only to the maintainers.

Include, as far as you can determine them:

- what the issue is and which component it affects (core, REST API, worker, MCP server, SDK,
  Docker image);
- a reproduction — the smallest sequence of calls or configuration that triggers it;
- the impact you believe it has (data exposure across which boundary, privilege gained, and by whom);
- the version, commit, or image digest you tested. `GET /v1/version` reports the deployed commit.

We will acknowledge the report and tell you whether we can reproduce it. If we can, we will agree
a disclosure timeline with you before publishing. If we cannot, we will say so and explain what we
tried rather than letting the report go quiet.

## What is in scope

The boundaries this project is responsible for enforcing:

- **Workspace isolation** — a credential bound to one workspace reading or writing another's
  collections, documents, chunks, or elements. Cross-workspace access is expected to return 404,
  not 403: the existence of another tenant's object is itself information.
- **Per-verb scope enforcement** — `rag:read` / `rag:write` / `rag:delete` on data routes and
  `rag:admin` on the key lifecycle. A key holding one verb must not reach another.
- **Anti-escalation on minting** — `rag:platform-admin` implies `rag:admin` and never a data
  scope. A plain admin key must not be able to mint `rag:platform-admin`, nor mint for a workspace
  it does not own. A minted data key is pinned to role `member` and must never reach the
  workspace-management surfaces (`/v1/api_keys`, `/v1/members`).
- **The single-use admin bootstrap** — `LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN` authenticates as a synthetic
  platform-admin **only** while `admin_bootstrap.consumed = false`. The consume-first flip is a
  compare-and-set; two concurrent bootstrap mints must yield exactly one success.
- **Fail-closed credential resolution** — with `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL=true`, a request that
  resolves no principal returns 401. It must never collapse into a default owner principal.
- **Secret handling** — credentials, document contents, or embeddings leaking into logs, traces,
  error messages, or OpenTelemetry attributes.
- **Injection** into the SQL layer, the retrieval pipeline, or the LLM answer path (including
  prompt injection carried by ingested documents that changes tool or query behaviour).
- **The published Docker image** and the dependency tree it ships.

## What is out of scope

- The security of *your* Postgres deployment, network, or reverse proxy.
- Denial of service through resource exhaustion on a self-hosted instance you control.
- Anything requiring an already-compromised host or database superuser.
- The `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=true` mode. It is named that way on purpose: it
  runs without persistence and, without a credential configured, resolves a default owner
  principal. It is a local-development affordance and is not a supported deployment posture.
- Findings from an automated scanner with no demonstrated exploit path — we will read them, but a
  report without a reproduction is triaged as a bug, not a vulnerability.

## A note on ingested content

LoopScale Rag indexes what you send it and answers from what it indexed. It does not classify document
contents for sensitivity, and retrieval does not re-check the trustworthiness of a chunk before it
reaches the model. Treat an index as being as sensitive — and as trusted — as the most sensitive
and least trustworthy document written into it.
