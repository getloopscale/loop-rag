/**
 * Scenario s001 — Collections CRUD via real HTTP.
 *
 * Exercises POST /v1/collections four ways (mirror of smoke.sh +
 * collections.contract.test.ts) against a real HTTP listener, asserting
 * the response shape matches what the @usetheo/rag/contract/collection
 * schema would validate. No mocks; real fetch over TCP.
 *
 * Does NOT call OpenAI (collections endpoint doesn't ingest). Future
 * sN-document-ingest scenarios will incur OpenAI cost.
 *
 * Plan: dogfood-run-skill v1.1 T3.2
 * ADR: D1 (real HTTP via @hono/node-server, NOT in-process app.request)
 */

import type { ScenarioResult } from '../../_helpers/evidence.js';

interface ScenarioCtx {
  readonly baseUrl: string;
  readonly fetch: typeof globalThis.fetch;
}

interface SubCaseResult {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
}

async function _postCollection(ctx: ScenarioCtx, body: unknown, contentType: string | null = 'application/json'): Promise<Response> {
  const headers: Record<string, string> = {};
  if (contentType !== null) headers['content-type'] = contentType;
  return ctx.fetch(`${ctx.baseUrl}/v1/collections`, {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function _subCase1_status201WithIdPattern(ctx: ScenarioCtx): Promise<SubCaseResult> {
  try {
    const res = await _postCollection(ctx, {});
    if (res.status !== 201) return { name: 'status201_with_id', passed: false, error: `expected status 201, got ${res.status}` };
    const body = await res.json() as { id?: string; name?: string | null; created_at?: string };
    if (typeof body.id !== 'string' || !/^col_[a-z0-9]+$/.test(body.id)) {
      return { name: 'status201_with_id', passed: false, error: `expected id matching /^col_[a-z0-9]+$/, got ${JSON.stringify(body.id)}` };
    }
    if (body.id.length < 8) {
      return { name: 'status201_with_id', passed: false, error: `id too short: ${body.id}` };
    }
    return { name: 'status201_with_id', passed: true };
  } catch (err) {
    return { name: 'status201_with_id', passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function _subCase2_echoesProvidedName(ctx: ScenarioCtx): Promise<SubCaseResult> {
  try {
    const res = await _postCollection(ctx, { name: 'dogfood-s001' });
    if (res.status !== 201) return { name: 'echoes_provided_name', passed: false, error: `expected 201, got ${res.status}` };
    const body = await res.json() as { name?: string | null };
    if (body.name !== 'dogfood-s001') {
      return { name: 'echoes_provided_name', passed: false, error: `expected name 'dogfood-s001', got ${JSON.stringify(body.name)}` };
    }
    return { name: 'echoes_provided_name', passed: true };
  } catch (err) {
    return { name: 'echoes_provided_name', passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function _subCase3_consecutiveCallsReturnDifferentIds(ctx: ScenarioCtx): Promise<SubCaseResult> {
  try {
    const res1 = await _postCollection(ctx, {});
    const res2 = await _postCollection(ctx, {});
    const body1 = await res1.json() as { id?: string };
    const body2 = await res2.json() as { id?: string };
    if (typeof body1.id !== 'string' || typeof body2.id !== 'string') {
      return { name: 'consecutive_calls_different_ids', passed: false, error: 'one of the responses lacked an id field' };
    }
    if (body1.id === body2.id) {
      return { name: 'consecutive_calls_different_ids', passed: false, error: `expected different ids, both were ${body1.id}` };
    }
    return { name: 'consecutive_calls_different_ids', passed: true };
  } catch (err) {
    return { name: 'consecutive_calls_different_ids', passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function _subCase4_noBody201(ctx: ScenarioCtx): Promise<SubCaseResult> {
  try {
    const res = await ctx.fetch(`${ctx.baseUrl}/v1/collections`, { method: 'POST' });
    if (res.status !== 201) return { name: 'no_body_returns_201', passed: false, error: `expected 201, got ${res.status}` };
    const body = await res.json() as { id?: string };
    if (typeof body.id !== 'string' || !body.id.startsWith('col_')) {
      return { name: 'no_body_returns_201', passed: false, error: `expected id starting with 'col_', got ${JSON.stringify(body.id)}` };
    }
    return { name: 'no_body_returns_201', passed: true };
  } catch (err) {
    return { name: 'no_body_returns_201', passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export default async function s001CollectionCrud(ctx: ScenarioCtx): Promise<ScenarioResult> {
  const startedAt = Date.now();

  const subCases = await Promise.all([
    _subCase1_status201WithIdPattern(ctx),
    _subCase2_echoesProvidedName(ctx),
    _subCase3_consecutiveCallsReturnDifferentIds(ctx),
    _subCase4_noBody201(ctx),
  ]);

  const passed = subCases.filter((s) => s.passed).length;
  const failed = subCases.length - passed;
  const errors = subCases.filter((s) => !s.passed).map((s) => `${s.name}: ${s.error ?? '(no error msg)'}`);

  const outcome: ScenarioResult['outcome'] = failed === 0 ? 'pass'
    : passed === 0 ? 'fail'
    : 'partial';

  return {
    id: 's001-collection-crud',
    outcome,
    sub_cases: subCases.length,
    passed,
    failed,
    duration_ms: Date.now() - startedAt,
    errors,
  };
}
