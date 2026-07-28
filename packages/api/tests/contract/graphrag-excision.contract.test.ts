/**
 * ROADMAP-v9 M2 — the excision contract test.
 *
 * Plan: .claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md
 *
 * This file is the Goal's named metric. Each task of the plan APPENDS its own
 * describe block:
 *   T0.1 — the decision record (ADR 0009 supersedes 0006 on carrying cost)
 *   T1.1 — the narrowed strategy enum + the typed 422 naming the removal
 *   T1.2 — the query router is gone
 *   T2.1 — the graph/global retrievers are gone
 *   T2.2 — the LLM extractors are gone, the heuristic one is kept
 *   T2.3 — the community substrate + the two community routes are gone
 *   T2.4 — the narrowed GraphStore port and the narrowed barrels
 *   T3.1 — no THEORAG_GRAPH_* flag survives
 *   T3.2 — the three dependencies are gone from manifest AND lockfile
 *   T3.3 — no eval/dogfood asset references a removed strategy
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { answerCacheKey } from '@usetheo/rag/caches';
import { REMOVED_STRATEGY_MESSAGE, RetrievalStrategySchema } from '@usetheo/rag/contract/retrieval';
import type { RetrieveParams } from '@usetheo/rag/contract/retrieval';
import { createStubEmbedder } from '@usetheo/rag/embedders';
import type { Pipeline } from '@usetheo/rag/pipeline';
import type { Retriever } from '@usetheo/rag/retrievers';
import type { ScoredChunk } from '@usetheo/rag/contract/chunk';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

const HERE = dirname(fileURLToPath(import.meta.url));
/** <repo-root> — tests/contract -> tests -> api -> packages -> root */
export const REPO_ROOT = resolve(HERE, '../../../..');

const ADR_0009 = resolve(REPO_ROOT, '.claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md');
const ADR_0006 = resolve(REPO_ROOT, '.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md');

const FALSIFICATION_DENIAL_HEADING = '## Why this is NOT a falsification';

function readAdr0009(): string {
  return readFileSync(ADR_0009, 'utf8');
}

/** Every production `.ts` under each package's `src` tree (tests excluded). */
function productionSources(): string[] {
  const roots = ['core', 'api', 'mcp', 'sdk'].map((p) => resolve(REPO_ROOT, 'packages', p, 'src'));
  const out: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith('.ts') && !e.name.includes('.test.')) out.push(full);
    }
  };
  for (const r of roots) walk(r);
  return out;
}

/** `file:line` for every production source line matching `re`. */
function grepProductionSources(re: RegExp, extraFiles: readonly string[] = []): string[] {
  const hits: string[] = [];
  for (const f of [...productionSources(), ...extraFiles.map((p) => resolve(REPO_ROOT, p))]) {
    if (!existsSync(f)) continue;
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (re.test(line)) hits.push(`${f.slice(REPO_ROOT.length + 1)}:${i + 1}`);
      });
  }
  return hits;
}

describe('T0.1 — ADR 0009 supersedes ADR 0006 on carrying-cost grounds', () => {
  it('adr_0009_exists_and_declares_supersedes_0006', () => {
    expect(existsSync(ADR_0009)).toBe(true);
    const body = readAdr0009();
    expect(body).toContain('**Supersedes:**');
    expect(body).toContain('0006-v8-corpus-scale-global-verdict');
  });

  it('adr_0006_carries_the_reciprocal_superseded_by_link', () => {
    const body = readFileSync(ADR_0006, 'utf8');
    const statusLine = body.split('\n').find((l) => l.startsWith('**Status:**'));
    expect(statusLine).toBeDefined();
    expect(statusLine).toContain('Superseded by');
    expect(statusLine).toContain('0009');
    // The v8-M3 structural gate invariant: disconfirming evidence still precedes confirming.
    const disconfirming = body.indexOf('## Disconfirming evidence');
    const confirming = body.indexOf('## Confirming evidence');
    expect(disconfirming).toBeGreaterThan(-1);
    expect(confirming).toBeGreaterThan(-1);
    expect(disconfirming).toBeLessThan(confirming);
  });

  it('adr_0009_declares_the_v8_m8_eval_declined_not_completed', () => {
    const body = readAdr0009();
    expect(body).toMatch(/^## Why this is NOT a falsification/m);
    expect(body).toContain('declined');
    expect(body).toContain('NORTH_STAR_INCONCLUSIVE');
  });

  it('adr_0009_falsification_guard_actually_split_the_document', () => {
    // EC-9: without this, a reworded heading makes the guard below scan an empty
    // set and pass vacuously, silently disarming the milestone's honesty check.
    const parts = readAdr0009().split(FALSIFICATION_DENIAL_HEADING);
    expect(parts.length).toBeGreaterThanOrEqual(2);
  });

  it('adr_0009_never_claims_falsification_outside_the_denial_section', () => {
    const body = readAdr0009();
    const parts = body.split(FALSIFICATION_DENIAL_HEADING);
    // parts[0] is everything before the denial section. parts[1] starts inside it and
    // runs to the next heading; take only up to the next '## ' to bound the section.
    const before = parts[0] ?? '';
    const afterSection = parts[1] ?? '';
    const nextHeading = afterSection.indexOf('\n## ');
    const after = nextHeading === -1 ? '' : afterSection.slice(nextHeading);
    for (const outside of [before, after]) {
      expect(outside).not.toMatch(/falsif/i);
    }
  });

  it('adr_0009_has_a_verification_reopen_condition', () => {
    const body = readAdr0009();
    expect(body).toMatch(/^## Verification/m);
    const idx = body.search(/^## Verification/m);
    const rest = body.slice(idx);
    const nextHeading = rest.indexOf('\n## ', 1);
    const section = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
    expect(section.length).toBeGreaterThanOrEqual(200);
  });

  it('adr_0009_declines_the_two_unwritten_proposals', () => {
    const body = readAdr0009();
    expect(body).toContain('TRD-2');
    expect(body).toContain('TRD-15');
    // They were audit suggestions, never files. Prove the files do not exist, so the
    // declination is honest rather than a claim that a real draft was retired.
    expect(existsSync(resolve(REPO_ROOT, '.claude/knowledge-base/adrs/0008-indice-de-grafo-derivado-best-effort.md'))).toBe(false);
    expect(existsSync(resolve(REPO_ROOT, '.claude/knowledge-base/adrs/0011-criterio-de-kill-do-graphrag.md'))).toBe(false);
  });

  it('adr_0009_lists_at_least_three_rejected_alternatives', () => {
    const body = readAdr0009();
    const idx = body.search(/^## Alternatives considered/m);
    expect(idx).toBeGreaterThan(-1);
    const rest = body.slice(idx);
    const nextHeading = rest.indexOf('\n## ', 1);
    const section = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
    const bullets = section.split('\n').filter((l) => l.startsWith('- **'));
    expect(bullets.length).toBeGreaterThanOrEqual(3);
  });
});

// ---------------------------------------------------------------------------
// T1.1 — the narrowed public contract and the typed 422 that names the removal
// ---------------------------------------------------------------------------

function makeStubRetriever(): Retriever {
  return {
    retrieve: vi.fn(async (params: RetrieveParams) => {
      const results: ScoredChunk[] = Array.from({ length: params.top_k }, (_, i) => ({
        id: `chk_${i}xxxxxxxxxxxxxxxxxxxxxxxx`,
        text: `Chunk text ${i}`,
        score: 0.9 - i * 0.02,
        index: i,
        metadata: {},
        document_id: `doc_${i}`,
        document_name: 'seed-doc.txt',
        document_metadata: {},
        links: {},
        content_type: 'text',
      }));
      return results;
    }),
  };
}

function makeStubPipeline(): Pipeline {
  return {
    ingest: vi.fn(),
    query: vi.fn(),
    answer: vi.fn(async () => ({
      id: 'ans_abcdefghijklmnopqrstuvwx',
      status: 'completed' as const,
      answer: 'stub',
      citations: [],
      retrieved_chunks: [],
      trace_id: 'trc_test_trace_id',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })),
    async *answerStream() {
      yield { type: 'done' as const, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
    },
  };
}

describe('T1.1 — strategy enum narrowed to three, graph/global rejected 422', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  function makeApp() {
    return createApp({
      collectionsRepository: collectionsRepo,
      retriever: makeStubRetriever(),
      embedder: createStubEmbedder({ dimensions: 1536 }),
      // /v1/answers and /v1/answers/stream are only mounted when a pipeline is wired.
      pipeline: makeStubPipeline(),
    });
  }

  async function post(path: string, body: unknown): Promise<Response> {
    return makeApp().request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('strategy_schema_rejects_graph', () => {
    const parsed = RetrievalStrategySchema.safeParse('graph');
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(REMOVED_STRATEGY_MESSAGE);
  });

  it('strategy_schema_rejects_global', () => {
    const parsed = RetrievalStrategySchema.safeParse('global');
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(REMOVED_STRATEGY_MESSAGE);
  });

  it('removed_strategy_message_names_both_removals_and_the_replacement', () => {
    // .claude/rules/testing.md § 4.1 — a negative-case test asserts the SPECIFIC
    // message, and the message is what turns "invalid enum value" into a
    // self-diagnosing failure for a client with 'graph' in a stored config.
    expect(REMOVED_STRATEGY_MESSAGE).toContain('graph');
    expect(REMOVED_STRATEGY_MESSAGE).toContain('global');
    expect(REMOVED_STRATEGY_MESSAGE).toContain('hybrid');
  });

  it('strategy_schema_options_are_exactly_the_three_survivors', () => {
    expect([...RetrievalStrategySchema.options].sort()).toEqual(['hybrid', 'keyword', 'vector']);
  });

  it('the_422_formatter_propagates_a_zod_issue_message', async () => {
    // EC-3 guard. Written against an UNRELATED existing schema rule so it proves the
    // formatter surfaces `issue.message` verbatim, independently of the enum edit.
    // If this cannot pass, the milestone's headline behavior is unreachable and the
    // fix belongs in the formatter, never in a per-schema workaround.
    const res = await post('/v1/retrievals', { query: 'hi', collection_id: seedCollectionId, top_k: 9999 });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; detail?: string; path?: string };
    expect(body.error).toBe('invalid_request');
    expect(body.path).toBe('top_k');
    // The schema's own message for the out-of-range bound, rendered verbatim.
    expect(body.detail).toBeDefined();
    expect(body.detail).not.toBe('validation failed');
    expect(body.detail?.length ?? 0).toBeGreaterThan(0);
  });

  it('retrievals_request_with_graph_is_rejected_422_naming_the_removal', async () => {
    const res = await post('/v1/retrievals', { query: 'hi', collection_id: seedCollectionId, strategy: 'graph' });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; detail?: string; path?: string };
    expect(body.error).toBe('invalid_request');
    expect(body.path).toBe('strategy');
    expect(body.detail).toBe(REMOVED_STRATEGY_MESSAGE);
  });

  it('answers_request_with_global_is_rejected_422_naming_the_removal', async () => {
    const res = await post('/v1/answers', { question: 'hi', collection_id: seedCollectionId, strategy: 'global' });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; detail?: string; path?: string };
    expect(body.error).toBe('invalid_request');
    expect(body.path).toBe('strategy');
    expect(body.detail).toBe(REMOVED_STRATEGY_MESSAGE);
  });

  it('answers_stream_request_with_graph_is_rejected_before_the_first_sse_token', async () => {
    const res = await post('/v1/answers/stream', { question: 'hi', collection_id: seedCollectionId, strategy: 'graph' });
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(text).not.toContain('data:');
    expect(text).toContain(REMOVED_STRATEGY_MESSAGE);
  });

  it('request_without_strategy_still_defaults_to_vector', async () => {
    // The default path is NOT collateral damage: retrieve-params defaults to 'vector'.
    const res = await post('/v1/retrievals', { query: 'hi', collection_id: seedCollectionId });
    expect(res.status).toBe(200);
  });

  it('answer_cache_key_for_surviving_strategies_is_unchanged', () => {
    // EC-10 — pinned literals captured from the pre-narrowing derivation. If the
    // enum edit shifted the canonical form, these change and the test fails. It also
    // proves a pre-deploy 'graph' cache entry cannot become reachable post-deploy.
    const base = { workspaceId: 'default', collectionId: 'col_1', epoch: 1, query: 'q' } as const;
    expect(answerCacheKey({ ...base, strategy: 'vector' }).key).toBe(
      '0244f5ab3b68ede9ec3c76e99a260d3e5be0294143a56ae34e741023016c50f6',
    );
    expect(answerCacheKey({ ...base, strategy: 'keyword' }).key).toBe(
      '9a52499f40f1a538a55306e7187b2f8d441d132ba1ac3da6a7383db8d1924c15',
    );
    expect(answerCacheKey({ ...base, strategy: 'hybrid' }).key).toBe(
      'f2086a87f625f29177dac9630aaf0771c7317c556ac4adee145a15402246d60e',
    );
  });

  it('openapi_document_advertises_exactly_three_strategies_on_all_three_routes', async () => {
    const res = await makeApp().request('/v1/openapi.json');
    expect(res.status).toBe(200);
    const spec = (await res.json()) as {
      paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema: { properties?: Record<string, { enum?: string[] }> } }> } }>>;
    };
    for (const path of ['/v1/retrievals', '/v1/answers', '/v1/answers/stream']) {
      const schema = spec.paths[path]?.['post']?.requestBody?.content['application/json']?.schema;
      const strategyEnum = schema?.properties?.['strategy']?.enum;
      expect(strategyEnum, `${path} strategy enum`).toEqual(['vector', 'keyword', 'hybrid']);
    }
  });

  it('sdk_strategy_union_has_no_graph_or_global', () => {
    // The SDK union is hand-written and NOT imported from core, so nothing
    // type-checks it against strategy.ts. That absent compile-time link is
    // exactly why this drift site is asserted textually.
    const src = readFileSync(resolve(REPO_ROOT, 'packages/sdk/src/types.ts'), 'utf8');
    expect(src).toMatch(/^export type RetrievalStrategy = 'vector' \| 'keyword' \| 'hybrid';$/m);
  });

  it('mcp_tool_schemas_declare_exactly_three_strategies', () => {
    // v9-M2 review round (F-mcp-5): the two hand-duplicated enums were collapsed into one
    // shared `strategySchema` const carrying the removal message, so this now asserts ONE
    // declaration (which both tools reference) rather than two. Fewer copies is the point:
    // the previous shape let `retrieve` and `ask` drift apart independently.
    const src = readFileSync(resolve(REPO_ROOT, 'packages/mcp/src/tools.ts'), 'utf8');
    const enums = src.match(/z\s*\n?\s*\.enum\(\[[^\]]*'vector'[^\]]*\]/g) ?? [];
    expect(enums.length).toBe(1);
    for (const e of enums) {
      expect(e).not.toContain("'graph'");
      expect(e).not.toContain("'global'");
    }
    // Both tools MUST consume that single declaration — otherwise the count above could
    // pass while one tool quietly declared its own inline enum under a different shape.
    expect((src.match(/strategy: strategySchema/g) ?? []).length).toBe(2);
  });

  it('mcp_strategy_rejection_message_matches_the_core_contract_message', async () => {
    // EC-11 (plan :587). MCP hand-duplicates the message because @usetheo/rag-mcp depends
    // only on the SDK, which is itself contract-tested to emit no core specifier. This is
    // the fourth contract surface joining the three HTTP routes on the SAME wording.
    const mcpSrc = readFileSync(resolve(REPO_ROOT, 'packages/mcp/src/tools.ts'), 'utf8');
    expect(mcpSrc).toContain(REMOVED_STRATEGY_MESSAGE);
    expect(mcpSrc).toMatch(/message: REMOVED_STRATEGY_MESSAGE/);
  });

  it('dispatcher_has_no_fallback_wrapper_left', () => {
    const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/server/providers/retriever-selection.ts'), 'utf8');
    for (const symbol of ['graphWithVectorFallback', 'createGraphRetriever', 'createGlobalRetriever']) {
      expect(src).not.toContain(symbol);
    }
  });

  it('no_production_source_declares_graph_or_global_as_a_strategy_value', () => {
    // Repo-wide guard: the enum lives at seven declaration sites and each can drift
    // independently. Asserted over the *narrowed* enum literals only.
    const files = [
      'packages/core/src/contract/retrieval/strategy.ts',
      'packages/api/src/server/handlers/retrievals.ts',
      'packages/api/src/server/handlers/answers.ts',
      'packages/api/src/server/handlers/answers-stream.ts',
      'packages/mcp/src/tools.ts',
      'packages/sdk/src/types.ts',
      'packages/api/src/server/providers/retriever-selection.ts',
    ];
    for (const f of files) {
      const src = readFileSync(resolve(REPO_ROOT, f), 'utf8');
      expect(src, `${f} still declares 'graph' as a strategy`).not.toMatch(/'vector',\s*'keyword',\s*'hybrid',\s*'graph'/);
    }
  });
});

// ---------------------------------------------------------------------------
// T1.2 — the query router is gone end to end (ADR D7)
// ---------------------------------------------------------------------------

describe('T1.2 — the query router is removed', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let seedCollectionId: string;

  beforeEach(async () => {
    collectionsRepo = createInMemoryCollectionsRepository();
    const created = await collectionsRepo.create('default', { name: 'seed', metadata: {} });
    seedCollectionId = created.id;
  });

  function makeApp() {
    return createApp({
      collectionsRepository: collectionsRepo,
      retriever: makeStubRetriever(),
      embedder: createStubEmbedder({ dimensions: 1536 }),
      pipeline: makeStubPipeline(),
    });
  }

  it('query_classifier_subpath_is_not_exported', () => {
    const manifest = JSON.parse(readFileSync(resolve(REPO_ROOT, 'packages/core/package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    };
    expect(Object.keys(manifest.exports)).not.toContain('./query-classifier');
    // D5 guard — the reranking subpath is NOT collateral damage.
    expect(Object.keys(manifest.exports)).toContain('./rerankers');
  });

  it('query_classifier_module_is_absent', () => {
    expect(existsSync(resolve(REPO_ROOT, 'packages/core/src/domain/query-classifier'))).toBe(false);
    expect(existsSync(resolve(REPO_ROOT, 'packages/api/src/server/providers/query-router.ts'))).toBe(false);
    expect(existsSync(resolve(REPO_ROOT, 'packages/api/src/server/providers/query-classifier-selection.ts'))).toBe(false);
  });

  it('no_production_source_references_the_router_flag', () => {
    const hits = grepProductionSources(/THEORAG_QUERY_ROUTER/);
    expect(hits).toEqual([]);
  });

  it('no_production_source_references_the_router_symbols', () => {
    const hits = grepProductionSources(/\b(routerPolicy|QueryClassifier|routeStrategy|buildRouterTrace)\b/);
    expect(hits).toEqual([]);
  });

  it('selectReranker_is_still_wired_in_app', () => {
    // D5 guard: the router removal must not reach the reranking composition.
    const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/server/app.ts'), 'utf8');
    expect((src.match(/selectReranker/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('answers_response_has_no_router_block', async () => {
    const res = await makeApp().request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'hi', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('router');
  });

  it('retrievals_response_has_no_router_block', async () => {
    const res = await makeApp().request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'hi', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('router');
  });

  it('answers_still_answers_without_a_classifier', async () => {
    const res = await makeApp().request('/v1/answers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'hi', collection_id: seedCollectionId }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answer?: string };
    expect(body.answer).toBeTruthy();
  });

  // Review round (2026-07-27), F-analytics-1. The router block outlived every producer:
  // at base 13f33e61 three handlers wrote `query_router_class`; at HEAD zero do. A required
  // response field that can only ever be `{}`/0 is the same silent-degradation pattern this
  // milestone exists to remove, relocated from retrieval to analytics — a caller cannot tell
  // "no fallback occurred" from "nothing records fallbacks anymore". The plan's declared
  // deferral (:296 R4 / :304 Q2) and ADR 0009 :136 scope the accepted permanent zeros to
  // `scale.communities` / `scale.extraction.tokens` ONLY, so this block was never covered.
  // These two tests replace the coverage deleted with `router-observability.contract.test.ts`.
  it('analytics_summary_response_has_no_router_block', async () => {
    const res = await makeApp().request('/v1/analytics');
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('router');
  });

  it('openapi_analytics_summary_declares_no_router_counters', async () => {
    const res = await makeApp().request('/v1/openapi.json');
    expect(res.status).toBe(200);
    const doc = (await res.json()) as {
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    const summary = doc.components.schemas['AnalyticsSummary'];
    expect(summary).toBeDefined();
    expect(Object.keys(summary!.properties ?? {})).not.toContain('router');
    // The removed class names must not survive as prose in the published document either.
    const asText = JSON.stringify(summary);
    for (const removed of ['global_sensemaking', 'multi_hop', 'local_fact']) {
      expect(asText).not.toContain(removed);
    }
  });

  it('the_analytics_sink_port_declares_no_router_counters', async () => {
    const mod = (await import('../../src/server/store/analytics-sink.js')) as Record<string, unknown>;
    expect(mod['RouterCounters']).toBeUndefined();
    const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/server/store/analytics-sink.ts'), 'utf8');
    expect(src).not.toContain('RouterCounters');
    // The write half of the same dead pipe: no producer sets these, so the optional
    // QueryEvent fields are dead too. The DB columns stay (ADR 0009 — the data survives).
    expect(src).not.toContain('query_router_class');
    expect(src).not.toContain('query_router_fallback');
  });

  it('no_npm_script_points_at_a_deleted_eval_file', () => {
    const manifest = JSON.parse(readFileSync(resolve(REPO_ROOT, 'packages/core/package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    for (const [name, cmd] of Object.entries(manifest.scripts)) {
      for (const m of cmd.matchAll(/(eval\/[\w.-]+\.ts)/g)) {
        expect(existsSync(resolve(REPO_ROOT, 'packages/core', m[1]!)), `script "${name}" -> ${m[1]}`).toBe(true);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// T2.1 — the graph and global retrievers are gone; the three survivors are not
// ---------------------------------------------------------------------------

describe('T2.1 — graph/global retrievers removed', () => {
  it('graph_and_global_retriever_modules_are_absent', () => {
    for (const f of [
      'packages/core/src/domain/retrievers/graph-retriever.ts',
      'packages/core/src/domain/retrievers/global-retriever.ts',
    ]) {
      expect(existsSync(resolve(REPO_ROOT, f)), f).toBe(false);
    }
  });

  it('retrievers_barrel_does_not_export_graph_or_global_factories', async () => {
    const barrel = (await import('@usetheo/rag/retrievers')) as Record<string, unknown>;
    for (const name of ['createGraphRetriever', 'createGlobalRetriever', 'queryAnchors']) {
      expect(barrel[name], name).toBeUndefined();
    }
  });

  it('retrievers_barrel_still_exports_the_three_survivors', async () => {
    const barrel = (await import('@usetheo/rag/retrievers')) as Record<string, unknown>;
    for (const name of ['createVectorRetriever', 'createKeywordRetriever', 'createHybridRetriever']) {
      expect(typeof barrel[name], name).toBe('function');
    }
  });

  it('no_source_references_the_deleted_retriever_factories', () => {
    expect(grepProductionSources(/\b(createGraphRetriever|createGlobalRetriever|queryAnchors)\b/)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// T2.2 — the LLM extractors go; the heuristic one stays (the OKF wiki calls it)
// ---------------------------------------------------------------------------

describe('T2.2 — LLM extractors removed, heuristic extractor kept', () => {
  it('llm_extractors_and_select_extractor_are_absent', () => {
    for (const f of ['llm-graph-extractor.ts', 'llm-entity-extractor.ts', 'select-extractor.ts']) {
      expect(existsSync(resolve(REPO_ROOT, 'packages/core/src/domain/extraction', f)), f).toBe(false);
    }
  });

  it('heuristic_extractor_is_still_exported_and_callable', async () => {
    const { createHeuristicExtractor } = await import('@usetheo/rag/pipeline');
    const extraction = createHeuristicExtractor().extract('Alice met Bob in Berlin');
    expect(extraction.entities.length).toBeGreaterThan(0);
  });

  it('okf_wiki_pages_still_build_from_a_heuristic_extraction', async () => {
    // The live OKF path end to end: heuristic extraction -> wiki page drafts.
    const { createHeuristicExtractor, buildOkfWikiPages } = await import('@usetheo/rag/pipeline');
    const extraction = createHeuristicExtractor().extract('Alice met Bob in Berlin');
    expect(buildOkfWikiPages(extraction, { sourceLabel: 'seed-doc' }).length).toBeGreaterThan(0);
  });

  it('okf_wiki_pages_handle_an_empty_extraction', async () => {
    const { buildOkfWikiPages } = await import('@usetheo/rag/pipeline');
    expect(buildOkfWikiPages({ entities: [], edges: [] }, { sourceLabel: 'seed-doc' })).toEqual([]);
  });

  it('extraction_barrel_no_longer_exports_the_llm_names', async () => {
    const barrel = (await import('@usetheo/rag/pipeline')) as Record<string, unknown>;
    for (const name of ['createLlmGraphExtractor', 'extractionSha', 'DEFAULT_ENTITY_TYPES', 'selectExtractor', 'parseExtraction', 'renderExtractionPrompt']) {
      expect(barrel[name], name).toBeUndefined();
    }
  });

  it('graph_extractor_docstring_no_longer_claims_graphrag_stage_1', () => {
    const head = readFileSync(resolve(REPO_ROOT, 'packages/core/src/domain/extraction/graph-extractor.ts'), 'utf8')
      .split('\n')
      .slice(0, 20)
      .join('\n');
    expect(head).not.toContain('GraphRAG Stage 1');
  });

  it('createHeuristicExtractor_is_still_reachable_from_the_documents_handler', () => {
    const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/server/handlers/documents.ts'), 'utf8');
    // The live OKF wiki materialisation path — the reason this module is kept at all.
    expect((src.match(/createHeuristicExtractor/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('extraction_directory_holds_exactly_one_source_file', () => {
    const files = readdirSync(resolve(REPO_ROOT, 'packages/core/src/domain/extraction'))
      .filter((f) => f.endsWith('.ts') && !f.includes('.test.'));
    expect(files.sort()).toEqual(['graph-extractor.ts', 'index.ts']);
  });
});

// ---------------------------------------------------------------------------
// T2.3 — the community substrate + its two routes go; GET .../graph stays (D6)
// ---------------------------------------------------------------------------

describe('T2.3 — community substrate removed, /graph kept', () => {
  it('community_modules_are_absent', () => {
    for (const f of ['community-store.ts', 'community-detection.ts', 'community-report.ts']) {
      expect(existsSync(resolve(REPO_ROOT, 'packages/core/src/domain/graph-store', f)), f).toBe(false);
    }
  });

  it('community_stages_are_absent', () => {
    for (const f of ['communities-stage.ts', 'community-reports-stage.ts']) {
      expect(existsSync(resolve(REPO_ROOT, 'packages/core/src/domain/pipeline/stages', f)), f).toBe(false);
    }
  });

  it('no_production_source_references_the_community_store', () => {
    expect(grepProductionSources(/\b(createCommunityStore|CommunityStore|detectCommunities)\b/)).toEqual([]);
  });

  it('no_production_source_imports_graphology_or_seedrandom', () => {
    expect(grepProductionSources(/from '(graphology|graphology-communities-louvain|seedrandom)/)).toEqual([]);
  });

  it('graph_handler_registers_exactly_one_route', () => {
    const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/server/handlers/graph.ts'), 'utf8');
    expect((src.match(/app\.get\('\/v1\/collections/g) ?? []).length).toBe(1);
    // No route PATH may mention communities (prose explaining the removal is fine and wanted).
    expect(src).not.toMatch(/(path|app\.get\()\s*:?\s*'\/v1\/collections\/[^']*communities/);
    expect(src).not.toContain('communityStore');
  });

  it('graph_handler_docstring_does_not_call_itself_a_graphrag_explorer', () => {
    const head = readFileSync(resolve(REPO_ROOT, 'packages/api/src/server/handlers/graph.ts'), 'utf8')
      .split('\n')
      .slice(0, 20)
      .join('\n');
    expect(head).not.toContain('GraphRAG');
  });

  it('level_param_is_documented_as_inert', () => {
    // EC-8 — `listGraph` uses `level` only to correlate against graph_communities, and
    // nothing writes that table any more, so level=0 and level=99 are provably identical.
    // Retaining a documented parameter that cannot change the response would recreate the
    // silent-no-op defect one layer down; the OpenAPI text must SAY it is inert.
    const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/server/handlers/graph.ts'), 'utf8');
    const levelDesc = /description: '([^']*)'/g;
    const descriptions = [...src.matchAll(levelDesc)].map((m) => m[1]!);
    const inert = descriptions.find((d) => /no effect|inert/i.test(d));
    expect(inert, 'the level param description must state it currently has no effect').toBeDefined();
  });

  it('graph_store_module_survives_whole', () => {
    // D4/D6: the wiki writes through it ungated; deleting it stops ALL ingest.
    expect(existsSync(resolve(REPO_ROOT, 'packages/core/src/domain/graph-store/graph-store.ts'))).toBe(true);
  });

  it('wiki_link_stage_is_untouched', () => {
    const src = readFileSync(
      resolve(REPO_ROOT, 'packages/core/src/domain/pipeline/stages/wiki-link-stage.ts'),
      'utf8',
    );
    expect(src).toContain('upsertEntities');
    expect(src).toContain('upsertEdges');
  });
});

// ---------------------------------------------------------------------------
// T2.4 — the GraphRAG stages go; the GraphStore port narrows; barrels narrow
// ---------------------------------------------------------------------------

describe('T2.4 — stages removed, GraphStore port narrowed', () => {
  const GRAPH_STORE = resolve(REPO_ROOT, 'packages/core/src/domain/graph-store/graph-store.ts');

  it('stage_files_are_absent', () => {
    for (const f of ['extract-stage.ts', 'communities-stage.ts', 'community-reports-stage.ts']) {
      expect(existsSync(resolve(REPO_ROOT, 'packages/core/src/domain/pipeline/stages', f)), f).toBe(false);
    }
  });

  it('graph_store_port_drops_the_extraction_cache_members', () => {
    const src = readFileSync(GRAPH_STORE, 'utf8');
    for (const gone of ['getCachedExtraction', 'putCachedExtraction', 'CachedExtraction']) {
      expect(src, gone).not.toContain(gone);
    }
  });

  it('graph_store_port_keeps_the_four_members_with_surviving_consumers', () => {
    const src = readFileSync(GRAPH_STORE, 'utf8');
    // upsertEntities/upsertEdges — the wiki link stage's write path.
    // listGraph — GET /v1/collections/{id}/graph.
    // countByWorkspace — KEPT against the plan's literal instruction: EC-6's security
    // grep found tests/integration/graph-store/graph-store-isolation.integration.test.ts
    // proving cross-workspace isolation THROUGH it. parsimony-ladder.md § Never on the
    // chopping block forbids trading security coverage for three fewer lines.
    for (const kept of ['upsertEntities', 'upsertEdges', 'listGraph', 'countByWorkspace']) {
      expect(src, kept).toContain(kept);
    }
  });

  it('graph_store_no_longer_imports_from_extraction', () => {
    // Removing the cache removes the last coupling between graph-store and extraction.
    expect(readFileSync(GRAPH_STORE, 'utf8')).not.toContain('../extraction/');
  });

  it('pipeline_barrel_still_exports_createGraphStore_and_the_wiki_helpers', async () => {
    const barrel = (await import('@usetheo/rag/pipeline')) as Record<string, unknown>;
    for (const name of ['createGraphStore', 'buildOkfWikiPages', 'parseWikilinks', 'createHeuristicExtractor', 'wikiLinkStage']) {
      expect(barrel[name], name).toBeDefined();
    }
  });

  it('pipeline_barrel_no_longer_exports_the_graphrag_names', async () => {
    const barrel = (await import('@usetheo/rag/pipeline')) as Record<string, unknown>;
    for (const name of ['createCommunityStore', 'communitiesStage', 'communityReportsStage', 'extractStage', 'createLlmGraphExtractor', 'extractionSha', 'DEFAULT_ENTITY_TYPES']) {
      expect(barrel[name], name).toBeUndefined();
    }
  });

  it('worker_stage_executor_still_runs_the_wiki_stage_ungated', () => {
    const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/worker-stage-executor.ts'), 'utf8');
    expect(src).toContain("doc.source_type === 'wiki'");
    expect(src).not.toContain('graphExtraction');
  });

  it('pipeline_deps_no_longer_declare_extractor_or_graphExtraction', () => {
    const src = readFileSync(resolve(REPO_ROOT, 'packages/core/src/domain/pipeline/types.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*(readonly )?extractor\?:/m);
    expect(src).not.toMatch(/^\s*(readonly )?graphExtraction\?:/m);
    // reranker stays — reranking is strategy-agnostic live product (D5).
    expect(src).toMatch(/reranker\?:/);
  });

  // Review round (2026-07-27), F-wire-2. The original assertion here read
  // "graphStore stays — the wiki writes through it", which was factually wrong about
  // THIS type: the wiki stage takes its own `WikiLinkStageDeps`, built at
  // worker-stage-executor.ts:270. `grep graphStore packages/core/src/domain/pipeline/*.ts`
  // returned exactly one hit — the declaration. A dead injection seam on a PUBLISHED
  // package whose docstring asserted a writer the module does not contain: a library
  // consumer passing `graphStore` to createAnswerPipeline got a silent no-op.
  it('pipeline_deps_no_longer_declare_the_dead_graph_store_seam', () => {
    const src = readFileSync(resolve(REPO_ROOT, 'packages/core/src/domain/pipeline/types.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*(readonly )?graphStore\?:/m);
    expect(src).not.toContain('GraphStore');
  });

  // Review round (2026-07-27), F-fallback-4. The observer had zero producers AND zero
  // consumers: its only two invocation sites were retriever-selection.ts:150,153, deleted
  // in T1.1. It stayed green only because two unit tests asserted forwarding along a path
  // nothing can reach — coverage of a dead wire reads exactly like coverage of a live one.
  // It survives on the PUBLISHED `@usetheo/rag/retrievers` and `/pipeline` subpaths.
  it('the_retriever_port_declares_no_fallback_observer', async () => {
    const barrel = (await import('@usetheo/rag/retrievers')) as Record<string, unknown>;
    expect(barrel['RetrieverFallbackObserver']).toBeUndefined();
    const src = readFileSync(resolve(REPO_ROOT, 'packages/core/src/domain/retrievers/types.ts'), 'utf8');
    expect(src).not.toContain('export type RetrieverFallbackObserver');
    // Assert the CODE shape, not the bare substring: the removal note above the port
    // names `onFallback` in prose, and a prose mention in a removal note is documentation,
    // not a live parameter — the same distinction T3.1's module-rename sweep already draws.
    expect(src).not.toMatch(/onFallback\??:/);
    // The port is back to a single parameter.
    expect(src).toMatch(/retrieve\(params: RetrieveParams\): Promise<ScoredChunk\[\]>;/);
  });

  it('query_options_no_longer_thread_a_fallback_observer', () => {
    const types = readFileSync(resolve(REPO_ROOT, 'packages/core/src/domain/pipeline/types.ts'), 'utf8');
    expect(types).not.toContain('onRetrieverFallback');
    const query = readFileSync(resolve(REPO_ROOT, 'packages/core/src/domain/pipeline/query.ts'), 'utf8');
    expect(query).not.toContain('onRetrieverFallback');
    const barrel = readFileSync(resolve(REPO_ROOT, 'packages/core/src/domain/retrievers/index.ts'), 'utf8');
    expect(barrel).not.toContain('RetrieverFallbackObserver');
  });

  it('the_wiki_stage_still_declares_its_own_graph_store_dependency', () => {
    // The invariant the deleted assertion MEANT to protect: the wiki's writer is
    // untouched. It lives on WikiLinkStageDeps, not on PipelineDeps.
    const stage = readFileSync(
      resolve(REPO_ROOT, 'packages/core/src/domain/pipeline/stages/wiki-link-stage.ts'),
      'utf8',
    );
    expect(stage).toMatch(/readonly graphStore: GraphStore;/);
    expect(stage).toContain('deps.graphStore.upsertEntities');
    const executor = readFileSync(resolve(REPO_ROOT, 'packages/api/src/worker-stage-executor.ts'), 'utf8');
    expect(executor).toContain('graphStore: deps.graphStore');
  });
});

// ---------------------------------------------------------------------------
// T3.1 — no THEORAG_GRAPH_* flag survives; graph-token-cap becomes env-flags
// ---------------------------------------------------------------------------

describe('T3.1 — graph flags and parseTokenCap removed', () => {
  it('no_theorag_graph_flag_in_any_production_source', () => {
    // The dogfood runner is included explicitly: it sits outside the api tsconfig
    // include, so a stale reference there surfaces only at dogfood-run time (EC-7).
    expect(grepProductionSources(/THEORAG_GRAPH/, ['packages/api/dogfood/runner.ts'])).toEqual([]);
  });

  it('parse_token_cap_is_gone_and_the_module_is_renamed', () => {
    expect(existsSync(resolve(REPO_ROOT, 'packages/api/src/graph-token-cap.ts'))).toBe(false);
    const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/env-flags.ts'), 'utf8');
    expect(src).not.toContain('parseTokenCap');
  });

  it('no_file_under_packages_still_names_the_old_module', () => {
    // EC-7: the sweep, not the two files the plan happened to list, is authoritative.
    // Matches the IMPORT SPECIFIER — a prose mention of the old name in a rename note is
    // documentation, not a broken import, and the failure mode EC-7 names is the latter.
    expect(grepProductionSources(/from '[^']*graph-token-cap/, ['packages/api/dogfood/runner.ts'])).toEqual([]);
  });

  // Review round (2026-07-27), F-envflag-7. The plan (:122) justified keeping BOTH helpers
  // because they "have non-graph callers and MUST survive". Measured against the base
  // commit, that premise was already false for `isEnvFlagTrue`: its only three callers were
  // app.ts:655 (THEORAG_QUERY_ROUTER), worker.ts:837 and dogfood/runner.ts:289 (both
  // THEORAG_GRAPH_EXTRACTION_LLM) — every one a graph or router flag, all deleted by this
  // same milestone. The plan's own premise was invalidated by its own execution.
  // `parseBatchSize` is the real survivor: worker.ts:1038 reads THEORAG_INGEST_BATCH_SIZE.
  it('parse_batch_size_survives_the_rename_and_is_the_only_export', async () => {
    const mod = (await import('../../src/env-flags.js')) as Record<string, unknown>;
    expect(mod['isEnvFlagTrue']).toBeUndefined();
    expect(typeof mod['parseBatchSize']).toBe('function');
    expect(Object.keys(mod).sort()).toEqual(['parseBatchSize']);
    expect((mod['parseBatchSize'] as (r?: string) => number)('50')).toBe(50);
  });

  it('no_production_source_calls_the_removed_env_flag_helper', () => {
    expect(grepProductionSources(/\bisEnvFlagTrue\b/, ['packages/api/dogfood/runner.ts'])).toEqual([]);
  });

  it('worker_wires_the_graph_store_unconditionally', () => {
    // The load-bearing invariant: worker-stage-executor requires graphStore !== undefined
    // for the UNGATED wiki stage, so making this conditional on anything would silently
    // disable the wiki link graph — the exact failure the roadmap's amendment caught.
    const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/worker.ts'), 'utf8');
    expect((src.match(/createGraphStore\(pool\)/g) ?? []).length).toBe(1);
    expect(src).not.toContain('graphExtraction');
  });
});

// ---------------------------------------------------------------------------
// T3.2 — the three dependencies are gone from the manifest AND the lockfile
// ---------------------------------------------------------------------------

const REMOVED_DEPS = ['graphology', 'graphology-communities-louvain', 'seedrandom', '@types/seedrandom'] as const;

/**
 * Direct dependencies declared by each workspace importer in `pnpm-lock.yaml`.
 *
 * EC-5 — the naive scan of the flat `packages:` section was REJECTED: pnpm keys that
 * section as `name@version:`, so a pattern requiring a colon straight after the bare
 * name matches nothing whether or not the removal happened. An assertion that cannot
 * fail is worse than no assertion, and certifying an unperformed removal is precisely
 * the graphrag failure this task cites as prior art (its CHANGELOG claims a NetworkX
 * removal its pyproject.toml still pins). The `importers:` section keys direct deps by
 * BARE name, so it is the section that can actually discriminate.
 */
function lockfileDirectDepsByImporter(): Map<string, Set<string>> {
  const raw = readFileSync(resolve(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8');
  const start = raw.indexOf('\nimporters:\n');
  expect(start, 'pnpm-lock.yaml has no importers: section').toBeGreaterThan(-1);
  const end = raw.indexOf('\npackages:\n', start);
  const block = raw.slice(start, end === -1 ? undefined : end);

  const out = new Map<string, Set<string>>();
  let importer = '';
  let inDeps = false;
  for (const line of block.split('\n')) {
    const importerMatch = /^ {2}(\S.*):$/.exec(line);
    if (importerMatch) {
      importer = importerMatch[1]!;
      out.set(importer, new Set());
      inDeps = false;
      continue;
    }
    if (/^ {4}(dependencies|devDependencies|optionalDependencies):$/.test(line)) {
      inDeps = true;
      continue;
    }
    if (/^ {4}\S/.test(line)) {
      inDeps = false;
      continue;
    }
    const depMatch = /^ {6}'?([^':]+)'?:$/.exec(line);
    if (inDeps && depMatch && importer !== '') out.get(importer)!.add(depMatch[1]!);
  }
  return out;
}

describe('T3.2 — graphology / seedrandom removed from manifest and lockfile', () => {
  it('core_manifest_declares_none_of_the_removed_deps', () => {
    const manifest = JSON.parse(readFileSync(resolve(REPO_ROOT, 'packages/core/package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      exports: Record<string, unknown>;
    };
    for (const dep of REMOVED_DEPS) {
      expect(manifest.dependencies?.[dep], `dependencies.${dep}`).toBeUndefined();
      expect(manifest.devDependencies?.[dep], `devDependencies.${dep}`).toBeUndefined();
    }
    // D5 guard on the task with the only plausible reach into it.
    expect(Object.keys(manifest.exports)).toContain('./rerankers');
  });

  it('lockfile_parser_actually_sees_the_workspace_importers', () => {
    // Guard on the guard: if the parser returned an empty map (a format change, a
    // renamed section), every assertion below would pass vacuously.
    const byImporter = lockfileDirectDepsByImporter();
    expect(byImporter.has('packages/core')).toBe(true);
    expect(byImporter.get('packages/core')!.size).toBeGreaterThan(5);
    expect(byImporter.get('packages/core')).toContain('zod');
  });

  it('lockfile_core_importer_declares_none_of_the_removed_deps', () => {
    const core = lockfileDirectDepsByImporter().get('packages/core')!;
    for (const dep of REMOVED_DEPS) expect(core, dep).not.toContain(dep);
  });

  it('lockfile_has_no_remaining_entry_from_any_importer', () => {
    // EC-5 companion: catches a re-introduction under a different workspace package.
    for (const [importer, deps] of lockfileDirectDepsByImporter()) {
      for (const dep of REMOVED_DEPS) expect(deps, `${importer} -> ${dep}`).not.toContain(dep);
    }
  });

  it('no_source_imports_any_of_the_removed_deps', () => {
    expect(grepProductionSources(/from '(graphology|graphology-communities-louvain|seedrandom)/)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// T3.3 — eval/dogfood assets retired; the removal is in the public CHANGELOG
// ---------------------------------------------------------------------------

describe('T3.3 — evidence surfaces retired and recorded', () => {
  const SCENARIOS = resolve(REPO_ROOT, 'packages/api/dogfood/scenarios');

  it('the_removed_strategy_scenarios_are_gone', () => {
    for (const s of [
      's015-graph-strategy',
      's016-answers-strategy',
      's017-global-sensemaking',
      's018-real-global-sensemaking',
      's019-router-observability',
      's021-scale-observability',
    ]) {
      expect(existsSync(resolve(SCENARIOS, s)), s).toBe(false);
    }
  });

  it('the_surviving_scenarios_are_still_discoverable_by_the_runner_glob', () => {
    // The runner glob-discovers scenarios/s*/scenario.ts, so a deletion needs no
    // manifest edit. Counted the way the RUNNER counts: a directory holding only an
    // expected.md is a planned-but-unimplemented scenario the glob never picks up, so
    // asserting on directory count would overstate live coverage.
    const runnable = readdirSync(SCENARIOS)
      .filter((d) => d.startsWith('s'))
      .filter((d) => existsSync(resolve(SCENARIOS, d, 'scenario.ts')));
    expect(runnable.length).toBe(15);
    expect(runnable).toContain('s000-multisurface-parity');
    expect(runnable).toContain('s020-document-subsurfaces');
  });

  it('no_surviving_scenario_references_a_removed_strategy', () => {
    // EC-15: the scenarios NOT on the deletion list matter most — s000 asserts parity
    // across API + SDK + MCP and would break silently if it named a removed strategy.
    const offenders: string[] = [];
    for (const d of readdirSync(SCENARIOS).filter((x) => x.startsWith('s'))) {
      const f = resolve(SCENARIOS, d, 'scenario.ts');
      if (!existsSync(f)) continue;
      const src = readFileSync(f, 'utf8');
      if (/strategy:\s*'(graph|global)'/.test(src) || /THEORAG_(GRAPH|QUERY_ROUTER)/.test(src)) offenders.push(d);
    }
    expect(offenders).toEqual([]);
  });

  // Review round (2026-07-27), F-eval-3. Nine modules under domain/eval lost their
  // only consumer when T1.2 deleted the `packages/core/eval/run-v8-*` runners, yet they
  // stayed published on the `./eval` subpath — which is exactly why /code-quality D1
  // reported zero dead code: knip treats a declared subpath as an entry point, so
  // publication HIDES death. GLOBAL_CONFIG / GRAPH_BOUNDED_CONFIG were the sharpest
  // instance: the barrel published the literal value the same milestone turned into a 422.
  it('the_eval_barrel_publishes_no_removed_strategy_literal', async () => {
    const barrel = (await import('@usetheo/rag/eval')) as Record<string, unknown>;
    for (const sym of ['GLOBAL_CONFIG', 'GRAPH_BOUNDED_CONFIG']) {
      expect(barrel[sym], sym).toBeUndefined();
    }
    // Guard on the guard: a typo'd subpath would make the loop above pass vacuously.
    expect(typeof barrel['runEvaluation']).toBe('function');
  });

  it('the_eval_barrel_publishes_no_consumerless_v8_verdict_symbol', async () => {
    const barrel = (await import('@usetheo/rag/eval')) as Record<string, unknown>;
    for (const sym of [
      'computeGateVerdict',
      'computeM1Verdict',
      'computeM5Verdict',
      'renderM5Table',
      'computeScaleCurve',
      'R2_FLOOR',
      'computePostureGate',
      'computeNorthStarVerdict',
      'aggregatePerStratum',
      'classifierMetrics',
      'communityReportHitRate',
      'isCommunityHit',
    ]) {
      expect(barrel[sym], sym).toBeUndefined();
    }
  });

  it('the_eval_modules_with_live_consumers_survive', () => {
    // The counterweight: this is a targeted orphan sweep, not a directory deletion.
    // Each of these is imported by a runner or an integration test that still exists.
    const EVAL = resolve(REPO_ROOT, 'packages/core/src/domain/eval');
    for (const f of ['metrics.ts', 'evaluator.ts', 'baseline.ts', 'curve-fit.ts', 'types.ts', 'index.ts']) {
      expect(existsSync(resolve(EVAL, f)), f).toBe(true);
    }
    for (const f of ['gate-verdict.ts', 'm1-verdict.ts', 'm5-verdict.ts', 'scale-curve.ts', 'posture-gate.ts', 'northstar-verdict.ts', 'aggregate-runs.ts', 'classifier-metrics.ts', 'community-hit.ts']) {
      expect(existsSync(resolve(EVAL, f)), f).toBe(false);
    }
  });

  it('every_eval_barrel_specifier_resolves_to_an_existing_module', () => {
    // RENAMED in the review round: this was called
    // `every_surviving_eval_barrel_export_is_reachable_from_a_real_consumer`, which
    // asserted more than the body checks. The body proves each barrel line names a
    // module that EXISTS; it never resolves a symbol and never looks for a consumer.
    // A green test whose name over-promises is worse than no test — it retires the
    // reader's attention on exactly the gap it leaves open.
    //
    // What is NOT proven here, stated so nobody re-derives it: symbol-level
    // reachability. The re-review measured 12 of 24 barrel exports with no consumer
    // THROUGH the barrel — which is not the same as dead (several are imported
    // directly from their module file), but is unverified either way. Closing that
    // needs the detector fix tracked in issue #138 (knip treats a declared subpath as
    // an entry point, so publication hides death); a hand-rolled symbol grep here
    // would just be a second gate whose name outruns its body.
    //
    // What it DOES buy: the subpath cannot re-accumulate a specifier pointing at a
    // module somebody deleted, which is the failure this milestone actually hit.
    const EVAL = resolve(REPO_ROOT, 'packages/core/src/domain/eval');
    const barrel = readFileSync(resolve(EVAL, 'index.ts'), 'utf8');
    const specifiers = [...barrel.matchAll(/from '\.\/([\w-]+)\.js'/g)].map((m) => m[1]!);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const spec of specifiers) {
      expect(existsSync(resolve(EVAL, `${spec}.ts`)), spec).toBe(true);
    }
  });

  // Review round (2026-07-27), F-docs-6. Six docstrings still cited modules this
  // milestone deleted, presenting them as live collaborators ("Sibling of
  // `extract-stage.ts`", "closing the extract-stage.ts:88-91 contract"). A comment that
  // explains current behavior in terms of a file that does not exist sends the next
  // reader hunting for it — the documentation form of the same defect. `env-flags.ts`
  // already did this correctly, so the fix is to copy that pattern, and this test is the
  // gate that makes the class non-recurring.
  //
  // It bans the module-CITATION form (`foo.ts`, foo.ts:12-15), not the bare word: naming
  // a removed thing in prose ("the query-router handlers deleted in T1.2") is a removal
  // note, which is documentation. That is the same line T3.1's rename sweep already draws.
  it('no_production_docstring_cites_a_module_this_milestone_deleted', () => {
    // Scoped to the v9-M2 deletion set on purpose. A repo-wide "every cited .ts must
    // exist" sweep was written first and run: it also surfaced 5 stale citations that
    // PREDATE this milestone (bootstrap-token.ts, post-connection.ts,
    // oauth-token-refresh.ts, api-key-scopes.ts). Those are real, and they are not this
    // milestone's to fix — absorbing them here would be scope creep, and allowlisting
    // them would be an un-sunset exemption. They are reported to the human instead.
    const DELETED_MODULES = [
      'extract-stage.ts',
      'select-extractor.ts',
      'community-store.ts',
      'community-detection.ts',
      'community-report.ts',
      'graph-retriever.ts',
      'global-retriever.ts',
      'query-router.ts',
      'router-retriever.ts',
      'graph-token-cap.ts',
      'gate-verdict.ts',
      'm1-verdict.ts',
      'm5-verdict.ts',
      'scale-curve.ts',
      'posture-gate.ts',
      'northstar-verdict.ts',
      'aggregate-runs.ts',
      'classifier-metrics.ts',
      'community-hit.ts',
    ];
    // Guard on the guard: every name above must really be absent, otherwise a survivor
    // in the list would make the sweep below assert something untrue.
    const stillPresent = DELETED_MODULES.filter((m) =>
      [
        `packages/core/src/domain/pipeline/stages/${m}`,
        `packages/core/src/domain/eval/${m}`,
        `packages/core/src/domain/retrievers/${m}`,
        `packages/api/src/server/providers/${m}`,
        `packages/api/src/${m}`,
      ].some((p) => existsSync(resolve(REPO_ROOT, p))),
    );
    expect(stillPresent).toEqual([]);

    const offenders: string[] = [];
    for (const f of [...productionSources(), resolve(REPO_ROOT, 'packages/api/dogfood/runner.ts')]) {
      if (!existsSync(f)) continue;
      readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          const trimmed = line.trim();
          // Comment lines only — a real import is the compiler's problem, not this gate's.
          if (!(trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*'))) return;
          for (const m of DELETED_MODULES) {
            if (line.includes(m)) offenders.push(`${f.slice(REPO_ROOT.length + 1)}:${i + 1} -> ${m}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it('no_production_source_still_describes_the_removed_extraction_flag', () => {
    // `graphExtraction` is a deleted env flag, not a module, so the citation sweep above
    // cannot see it. wiki-link-stage.ts explained its always-on behavior by contrast with
    // a gate that no longer exists.
    expect(grepProductionSources(/graphExtraction/, ['packages/api/dogfood/runner.ts'])).toEqual([]);
  });

  it('no_eval_asset_references_a_removed_strategy', () => {
    const evalDir = resolve(REPO_ROOT, 'packages/core/eval');
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith('.ts') && /strategy:\s*'(graph|global)'/.test(readFileSync(full, 'utf8'))) {
          offenders.push(full.slice(REPO_ROOT.length + 1));
        }
      }
    };
    walk(evalDir);
    expect(offenders).toEqual([]);
  });

  it('changelog_removed_section_names_the_two_strategies_in_whatever_version_carries_them', () => {
    // WAS version-pinned, and that was the bug: the slice ran from `## [Unreleased]`
    // to the literal `## [0.0.0-rc.88]`, so it asserted the v9-M2 entries were sitting
    // in `[Unreleased]`. `[Unreleased]` is emptied by EVERY release cut by design
    // (cycle-release § changelog-rewrite promotes its body under the new version), so
    // the test went red the moment v9-M2 actually shipped as rc.89 — punishing the
    // release it was written to protect, and it would have re-broken at every release
    // after that. Issue #145.
    //
    // The durable claim is not WHERE the entries live but THAT they exist: the
    // CHANGELOG must carry a `### Removed` section naming this removal, in whichever
    // version ends up carrying it. Scanning every `### Removed` block also keeps the
    // test honest if a future edit splits the entries across versions.
    const body = readFileSync(resolve(REPO_ROOT, 'CHANGELOG.md'), 'utf8');
    const TOKENS = ['graph', 'global', '0009', 'graphology', 'seedrandom', 'THEORAG_GRAPH'];

    const blocks: string[] = [];
    for (let i = body.indexOf('### Removed'); i !== -1; i = body.indexOf('### Removed', i + 1)) {
      // A section ends at the next heading of any level, whichever comes first.
      const next = body.slice(i + 1).search(/\n#{2,3} /);
      blocks.push(next === -1 ? body.slice(i) : body.slice(i, i + 1 + next));
    }
    expect(blocks.length, 'CHANGELOG has no ### Removed section at all').toBeGreaterThan(0);

    const carrier = blocks.find((b) => TOKENS.every((t) => b.includes(t)));
    expect(
      carrier,
      `no single ### Removed block names all of: ${TOKENS.join(', ')} — the v9-M2 ` +
        `removal must stay documented somewhere in the CHANGELOG`,
    ).toBeDefined();
    expect(carrier!.length).toBeGreaterThan(200);
  });

  it('row_count_baseline_file_exists_and_names_all_six_tables', () => {
    const f = resolve(REPO_ROOT, '.claude/knowledge-base/releases/graph-table-row-counts-2026-07-26.md');
    expect(existsSync(f)).toBe(true);
    const body = readFileSync(f, 'utf8');
    for (const t of [
      'graph_entities',
      'graph_edges',
      'graph_communities',
      'graph_community_members',
      'graph_community_reports',
      'graph_extraction_cache',
    ]) {
      expect(body, t).toContain(t);
    }
    // The counts are dev-environment zeros; the file must say so rather than let a
    // reader mistake them for a production measurement (Unbreakable Rule 3).
    expect(body).toMatch(/development-environment counts/i);
    expect(body).toMatch(/production counts are outstanding/i);
  });

  it('the_v8_m3_adr_structural_gate_survives', () => {
    // Its subject is ADR 0006's STRUCTURE, which T0.1 deliberately preserved. Deleting
    // it would remove the guard that stops a future edit rewriting a superseded record.
    expect(
      existsSync(resolve(REPO_ROOT, 'packages/core/tests/integration/eval/v8-m3-verdict-adr.integration.test.ts')),
    ).toBe(true);
  });
});
