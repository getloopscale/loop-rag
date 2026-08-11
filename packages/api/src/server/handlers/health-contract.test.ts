/**
 * The ecosystem-canonical health names (B-116, contract rule D5).
 *
 * # What was here
 *
 * `/v1/healthz` and `/v1/healthz/ready`, described in this repo's own header as "K8s-idiomatic
 * (theo-memory pattern)". The pattern is right and the reasoning behind it — liveness never
 * touching the DB so a blip does not restart a recoverable process — is exactly what the contract
 * asks for. Only the spelling differs.
 *
 * Measured across nine services for the HTTP surface contract (B-115): four spelled it `healthz`,
 * three spelled it `health`, and the rest invented their own. The contract picked `health` because
 * the `z` suffix is a Kubernetes-era convention that means nothing to someone calling a `/v1` API,
 * and it stays perfectly valid outside the versioned prefix where cluster probes point.
 *
 * # Why adding rather than renaming
 *
 * The Docker HEALTHCHECK points at `/v1/healthz` — this repo's header says so. Renaming it makes
 * the container report unhealthy the moment this deploys. Additive by contract: both answer, the
 * old one is removed by its own item after a deprecation deadline.
 *
 * # What the canonical readiness must NOT become
 *
 * An alias of liveness. This service's readiness carries three distinct answers — `ok`, `fail`,
 * and `ephemeral` for a process that booted without persistence — and collapsing that into "the
 * process is up" would throw away the one distinction that keeps traffic off a Pod which can only
 * return errors.
 */
import { describe, expect, it } from 'vitest';
import { OpenAPIHono } from '@hono/zod-openapi';

import { registerHealthzRoute, registerReadyzRoute } from './healthz.js';

function app(opts: { dbFails?: boolean; ephemeral?: boolean } = {}) {
  const a = new OpenAPIHono();
  registerHealthzRoute(a);
  registerReadyzRoute(
    a,
    async () => {
      if (opts.dbFails === true) throw new Error('db unreachable');
    },
    opts.ephemeral,
  );
  return a;
}

describe('the canonical operational names', () => {
  it('test_canonical_liveness_is_served', async () => {
    const res = await app().request('/v1/health');
    expect(res.status, '/v1/health is the contract name for liveness').toBe(200);
  });

  it('test_canonical_readiness_is_served', async () => {
    const res = await app().request('/v1/health/ready');
    expect(res.status, '/v1/health/ready is the contract name for readiness').toBe(200);
  });

  it('test_canonical_readiness_fails_when_the_database_does', async () => {
    const res = await app({ dbFails: true }).request('/v1/health/ready');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { checks?: { db?: string } }).checks?.db).toBe('fail');
  });

  it('test_canonical_readiness_keeps_the_ephemeral_distinction', async () => {
    // The answer this service has that most do not: a process that booted WITHOUT persistence is
    // permanently incapable, not merely un-probed. Losing it under the new name would send traffic
    // to a Pod that can only return errors — the precise case ADR 0008 D5 exists for.
    const res = await app({ ephemeral: true }).request('/v1/health/ready');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { checks?: { db?: string } }).checks?.db).toBe('ephemeral');
  });

  it('test_canonical_liveness_is_database_independent', async () => {
    // Liveness answering 503 over a DB blip gets a recoverable process restarted. This repo's own
    // header argues for it; the canonical name has to keep the property, not just the path.
    const res = await app({ dbFails: true }).request('/v1/health');
    expect(res.status).toBe(200);
  });

  it('test_the_healthz_pair_still_answers', async () => {
    // The Docker HEALTHCHECK points here. Additive migration: nothing that probes today changes.
    for (const path of ['/v1/healthz', '/v1/healthz/ready']) {
      const res = await app().request(path);
      expect(res.status, `${path} stopped answering`).toBe(200);
    }
  });

  it('test_both_names_are_in_the_document', () => {
    // The ecosystem contract checker reads the document and nothing else. A canonical route that
    // is served and undocumented is a route it never checks.
    //
    // Read from the registry rather than by requesting `/v1/openapi.json`: the doc ROUTE is
    // mounted by the composition root, not by these two registrars, so requesting it here returned
    // 404 and the assertion would have been made against an empty object. The vacuity guard below
    // is what caught that.
    const doc = app().getOpenAPIDocument({ openapi: '3.0.0', info: { title: 't', version: '0' } });
    const paths = Object.keys(doc.paths ?? {});

    expect(paths.length, 'no document was produced — the assertions below would be vacuous').toBeGreaterThan(0);
    expect(paths).toContain('/v1/health');
    expect(paths).toContain('/v1/health/ready');
    // The pair they mirror stays documented too: a client generated from this spec during the
    // migration window must still see the path its probe uses today.
    expect(paths).toContain('/v1/healthz');
  });
});
