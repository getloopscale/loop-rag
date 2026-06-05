/**
 * Scenario s001 — Collections CRUD via real HTTP.
 *
 * Exercises the full /v1/collections surface (POST + GET list + GET by_id
 * + PATCH + DELETE + 404 paths) against a real HTTP listener. This is
 * the INTEGRATION layer for looprag-api per testing.md pyramid
 * + cycle-dogfood-run.md (E2E lane).
 *
 * No mocks; real fetch over TCP. Does NOT call OpenAI (collections
 * endpoint doesn't ingest). Future sN-document-ingest scenarios will
 * incur OpenAI cost.
 *
 * Plan: dogfood-run v1.1 T3.2 (POST sub-cases) +
 *       r4-api-collections-baseline close-out (GET/PATCH/DELETE/404 sub-cases)
 * ADR: D1 (real HTTP via @hono/node-server, NOT in-process app.request)
 */

import type { ScenarioResult } from '../../_helpers/evidence.js';
import { isPgBoundSlug } from '../../_helpers/pg-bound-slugs.js';

interface ScenarioCtx {
  readonly baseUrl: string;
  readonly fetch: typeof globalThis.fetch;
}

interface SubCaseResult {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
}

/**
 * H5 absorbed (F-test-2 — UNIQUE collision on second run): collections.name
 * is UNIQUE NOT NULL at the schema level. Without a per-run nonce, the
 * second invocation of `SLICE_SLUG=r4-api-collections-pg pnpm dogfood-run`
 * would collide on fixed names like 'dogfood-s001' / 'list-target' / etc,
 * surface as 500, and trip DOGFOOD_REGRESSION. `_nonce` is computed once
 * per scenario invocation so all sub-cases within a single run share it
 * (preserving log-readability) but distinct runs get distinct values.
 */
const _nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function _withNonce(base: string): string {
  return `${base}-${_nonce}`;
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
  const expected = _withNonce('dogfood-s001');
  try {
    const res = await _postCollection(ctx, { name: expected });
    if (res.status !== 201) return { name: 'echoes_provided_name', passed: false, error: `expected 201, got ${res.status}` };
    const body = await res.json() as { name?: string | null };
    if (body.name !== expected) {
      return { name: 'echoes_provided_name', passed: false, error: `expected name '${expected}', got ${JSON.stringify(body.name)}` };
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

async function _subCase5_listIncludesCreated(ctx: ScenarioCtx): Promise<SubCaseResult> {
  try {
    const created = await (await _postCollection(ctx, { name: _withNonce('list-target') })).json() as { id?: string };
    if (typeof created.id !== 'string') {
      return { name: 'list_includes_created', passed: false, error: 'POST did not return an id' };
    }
    const res = await ctx.fetch(`${ctx.baseUrl}/v1/collections`);
    if (res.status !== 200) return { name: 'list_includes_created', passed: false, error: `expected 200, got ${res.status}` };
    const body = await res.json() as { items?: { id: string }[] };
    if (!Array.isArray(body.items)) {
      return { name: 'list_includes_created', passed: false, error: 'response missing items[] array' };
    }
    const found = body.items.some((item) => item.id === created.id);
    if (!found) {
      return { name: 'list_includes_created', passed: false, error: `created id ${created.id} not in list of ${body.items.length} items` };
    }
    return { name: 'list_includes_created', passed: true };
  } catch (err) {
    return { name: 'list_includes_created', passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function _subCase6_getByIdRoundtrip(ctx: ScenarioCtx): Promise<SubCaseResult> {
  const expected = _withNonce('getbyid-target');
  try {
    const created = await (await _postCollection(ctx, { name: expected })).json() as { id?: string };
    if (typeof created.id !== 'string') {
      return { name: 'get_by_id_roundtrip', passed: false, error: 'POST did not return an id' };
    }
    const res = await ctx.fetch(`${ctx.baseUrl}/v1/collections/${created.id}`);
    if (res.status !== 200) return { name: 'get_by_id_roundtrip', passed: false, error: `expected 200, got ${res.status}` };
    const body = await res.json() as { id?: string; name?: string | null };
    if (body.id !== created.id) {
      return { name: 'get_by_id_roundtrip', passed: false, error: `id mismatch: created ${created.id}, got ${body.id}` };
    }
    if (body.name !== expected) {
      return { name: 'get_by_id_roundtrip', passed: false, error: `name mismatch: expected '${expected}', got ${JSON.stringify(body.name)}` };
    }

    // 404 path for unknown id
    const notFoundRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections/col_does_not_exist_xyz`);
    if (notFoundRes.status !== 404) {
      return { name: 'get_by_id_roundtrip', passed: false, error: `unknown id should 404, got ${notFoundRes.status}` };
    }
    return { name: 'get_by_id_roundtrip', passed: true };
  } catch (err) {
    return { name: 'get_by_id_roundtrip', passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function _subCase7_patchRename(ctx: ScenarioCtx): Promise<SubCaseResult> {
  const original = _withNonce('patch-original');
  const renamed = _withNonce('patch-renamed');
  try {
    const created = await (await _postCollection(ctx, { name: original })).json() as { id?: string };
    if (typeof created.id !== 'string') {
      return { name: 'patch_rename', passed: false, error: 'POST did not return an id' };
    }
    const patchRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: renamed }),
    });
    if (patchRes.status !== 200) return { name: 'patch_rename', passed: false, error: `expected 200, got ${patchRes.status}` };
    const body = await patchRes.json() as { name?: string | null };
    if (body.name !== renamed) {
      return { name: 'patch_rename', passed: false, error: `expected name '${renamed}', got ${JSON.stringify(body.name)}` };
    }

    // 404 path
    const notFoundRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections/col_unknown_patch`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'whatever' }),
    });
    if (notFoundRes.status !== 404) {
      return { name: 'patch_rename', passed: false, error: `unknown id PATCH should 404, got ${notFoundRes.status}` };
    }
    return { name: 'patch_rename', passed: true };
  } catch (err) {
    return { name: 'patch_rename', passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function _subCase8_deleteRemoves(ctx: ScenarioCtx): Promise<SubCaseResult> {
  try {
    const created = await (await _postCollection(ctx, { name: _withNonce('delete-target') })).json() as { id?: string };
    if (typeof created.id !== 'string') {
      return { name: 'delete_removes', passed: false, error: 'POST did not return an id' };
    }
    const delRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections/${created.id}`, { method: 'DELETE' });
    if (delRes.status !== 204) return { name: 'delete_removes', passed: false, error: `expected 204, got ${delRes.status}` };

    // Verify the GET now 404s
    const getRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections/${created.id}`);
    if (getRes.status !== 404) {
      return { name: 'delete_removes', passed: false, error: `GET after DELETE should 404, got ${getRes.status}` };
    }

    // Second DELETE returns 404 (operator-visible idempotency)
    const delRes2 = await ctx.fetch(`${ctx.baseUrl}/v1/collections/${created.id}`, { method: 'DELETE' });
    if (delRes2.status !== 404) {
      return { name: 'delete_removes', passed: false, error: `second DELETE should 404, got ${delRes2.status}` };
    }
    return { name: 'delete_removes', passed: true };
  } catch (err) {
    return { name: 'delete_removes', passed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Sub-case 9 — persistence_roundtrip_pg (T4.1, R4.1.2 slice).
 *
 * Env-gated by SLICE_SLUG=r4-api-collections-pg: when the slice is NOT
 * r4-api-collections-pg, this returns skipped-as-passed so other slices
 * (and the rc.9 baseline) do not appear regressed. When the slice IS
 * r4-api-collections-pg AND LOOPKNOWLEDGE_PG_URI is set, it opens its own
 * pg.Client (independent of the runner's pool injection), POSTs a
 * collection over HTTP, then runs a raw `SELECT id, name FROM collections
 * WHERE id = $1` to prove persistence reached Postgres.
 */
async function _subCase9_persistenceRoundtripPg(ctx: ScenarioCtx): Promise<SubCaseResult> {
  // F-arch-pass2-7 absorbed: shared pg-bound-slugs source of truth.
  if (!isPgBoundSlug(process.env['SLICE_SLUG'])) {
    return { name: 'persistence_roundtrip_pg', passed: true };
  }
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (pgUri === undefined || pgUri === '') {
    return {
      name: 'persistence_roundtrip_pg',
      passed: false,
      error: 'SLICE_SLUG=r4-api-collections-pg but LOOPKNOWLEDGE_PG_URI is not set',
    };
  }
  try {
    const expected = _withNonce('pg-roundtrip');
    const created = (await (await _postCollection(ctx, { name: expected })).json()) as {
      id?: string;
      name?: string | null;
    };
    if (typeof created.id !== 'string') {
      return {
        name: 'persistence_roundtrip_pg',
        passed: false,
        error: 'POST did not return an id',
      };
    }
    // H4 absorbed (F-test-1 / F-tests-2): also exercise the null-name →
    // synthetic INSERT → reverse-mapping → null path at the dogfood layer.
    // The dogfood gate runs on every /implement halt-loop while the
    // integration suite does not — without this assertion, a regression of
    // _mapRow to prefix-based reversal would slip past the slice-evolutive
    // regression detector.
    const createdNullName = (await (await _postCollection(ctx, {})).json()) as {
      id?: string;
      name?: string | null;
    };
    if (typeof createdNullName.id !== 'string') {
      return { name: 'persistence_roundtrip_pg', passed: false, error: 'POST {} did not return an id' };
    }
    if (createdNullName.name !== null) {
      return {
        name: 'persistence_roundtrip_pg',
        passed: false,
        error: `expected HTTP body.name=null for null POST, got ${JSON.stringify(createdNullName.name)}`,
      };
    }
    // Raw DB read — bypasses the HTTP read path so we prove persistence,
    // not Map round-tripping.
    const { Client } = await import('pg');
    const client = new Client({ connectionString: pgUri });
    await client.connect();
    try {
      const result = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM collections WHERE id = $1',
        [created.id],
      );
      if (result.rowCount === 0) {
        return {
          name: 'persistence_roundtrip_pg',
          passed: false,
          error: `id ${created.id} not found in DB after POST`,
        };
      }
      const row = result.rows[0];
      if (row === undefined || row.name !== expected) {
        return {
          name: 'persistence_roundtrip_pg',
          passed: false,
          error: `expected DB name '${expected}', got ${JSON.stringify(row?.name)}`,
        };
      }
      // H4: assert the null-name row stored synthetic 'unnamed-{id.slice(-8)}'
      const syntheticExpected = `unnamed-${createdNullName.id.slice(-8)}`;
      const nullResult = await client.query<{ name: string }>(
        'SELECT name FROM collections WHERE id = $1',
        [createdNullName.id],
      );
      if (nullResult.rowCount === 0) {
        return {
          name: 'persistence_roundtrip_pg',
          passed: false,
          error: `null-name id ${createdNullName.id} not found in DB`,
        };
      }
      const nullRow = nullResult.rows[0];
      if (nullRow === undefined || nullRow.name !== syntheticExpected) {
        return {
          name: 'persistence_roundtrip_pg',
          passed: false,
          error: `null-name DB row should store synthetic '${syntheticExpected}', got ${JSON.stringify(nullRow?.name)} — EC-2 invariant regression`,
        };
      }
      return { name: 'persistence_roundtrip_pg', passed: true };
    } finally {
      await client.end();
    }
  } catch (err) {
    return {
      name: 'persistence_roundtrip_pg',
      passed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export default async function s001CollectionCrud(ctx: ScenarioCtx): Promise<ScenarioResult> {
  const startedAt = Date.now();

  // POST sub-cases (Promise.all — each creates its own collection; no shared
  // state between them, so concurrent is safe).
  // GET/PATCH/DELETE sub-cases (also Promise.all — each is self-contained:
  // POSTs its own target, then operates on it. No cross-sub-case dependency.)
  // Sub-case 9 (persistence_roundtrip_pg) is env-gated; harmless skip on other slices.
  const subCases = await Promise.all([
    _subCase1_status201WithIdPattern(ctx),
    _subCase2_echoesProvidedName(ctx),
    _subCase3_consecutiveCallsReturnDifferentIds(ctx),
    _subCase4_noBody201(ctx),
    _subCase5_listIncludesCreated(ctx),
    _subCase6_getByIdRoundtrip(ctx),
    _subCase7_patchRename(ctx),
    _subCase8_deleteRemoves(ctx),
    _subCase9_persistenceRoundtripPg(ctx),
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
