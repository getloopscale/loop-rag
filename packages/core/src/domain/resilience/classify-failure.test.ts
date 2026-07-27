/**
 * v9-M3 T1.1 — the shared external-failure classifier.
 *
 * Plan: .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md § T1.1 (ADR D7)
 *
 * ONE function answers two questions — "retry this?" and "count this toward the
 * breaker?" — so the two policies cannot drift apart. Every breaker in the v9-M3
 * reference corpus counts non-retryable failures toward tripping, and one contradicts
 * itself inside a single file (declares 3xx/4xx permanently non-retryable, then counts
 * them). The consequence is concrete: a tenant returning a steady 401 opens a circuit
 * the code already decided was pointless to retry. `error-handling.md § 2` requires
 * recoverable and unrecoverable to be distinguished, so copying the prior art here
 * would violate a project rule.
 *
 * The vendor blocks at the bottom are the EC-3 tests, and they are the reason this
 * classifier is NOT the two-line `err.status` matcher the plan sketched — see the
 * measured shapes recorded there.
 */
import { APIConnectionError as AnthropicConnectionError, APIError as AnthropicAPIError, APIUserAbortError as AnthropicAbortError, RetryableError as AnthropicRetryableError } from '@anthropic-ai/sdk';
import { CohereError, CohereTimeoutError } from 'cohere-ai';
import OpenAI, { APIConnectionError as OpenAIConnectionError, APIError as OpenAIAPIError, APIUserAbortError as OpenAIAbortError } from 'openai';
import { describe, expect, it } from 'vitest';

import { classifyExternalFailure, explainExternalFailure } from './classify-failure.js';

describe('classifyExternalFailure — status classes', () => {
  it('test_classify_returns_retryable_for_transient_statuses', () => {
    for (const status of [408, 429, 500, 502, 503, 504]) {
      expect(classifyExternalFailure({ status }), `status ${status}`).toBe('retryable');
    }
  });

  it('test_classify_returns_terminal_for_client_errors', () => {
    // THE corpus bug, encoded as a test: a steady 401 must never open a circuit.
    for (const status of [400, 401, 403, 404, 422]) {
      expect(classifyExternalFailure({ status }), `status ${status}`).toBe('terminal');
    }
  });

  it('test_classify_returns_terminal_for_abort_error', () => {
    // Load-bearing invariant: T0.2's deadline surfaces as an abort. If it were
    // retryable, the deadline would be retried; if it counted toward the breaker, a
    // slow-but-healthy provider would trip its own circuit via OUR deadline — a
    // self-inflicted outage.
    const err = new Error('aborted');
    err.name = 'AbortError';
    expect(classifyExternalFailure(err)).toBe('terminal');
  });

  it('test_classify_returns_retryable_for_network_codes', () => {
    for (const code of ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN']) {
      expect(classifyExternalFailure({ code }), code).toBe('retryable');
    }
  });

  it('test_classify_returns_terminal_for_unrecognised_shapes', () => {
    // Negative cases (`testing.md § 4.1`). Fail-closed on CLASSIFICATION is fail-open
    // on AVAILABILITY: an unrecognised error must never trip a circuit on a mystery.
    for (const value of [null, undefined, 'a string', 42, {}, [], new Error('plain')]) {
      expect(classifyExternalFailure(value), JSON.stringify(value)).toBe('terminal');
    }
  });

  it('test_classify_ignores_a_non_numeric_status', () => {
    expect(classifyExternalFailure({ status: '503' })).toBe('terminal');
    expect(classifyExternalFailure({ status: Number.NaN })).toBe('terminal');
  });

  it('test_classify_survives_a_self_referential_cause_chain', () => {
    // Negative case: a cyclic `cause` must not hang the classifier. A hang here would
    // stall the request that is already failing.
    const a: { code?: string; cause?: unknown } = {};
    const b: { cause?: unknown } = { cause: a };
    a.cause = b;
    expect(classifyExternalFailure(a)).toBe('terminal');
  });
});

/**
 * EC-3 — the classifier must find the status on the REAL error object each vendor
 * throws, not on the idealised `{status}` shape.
 *
 * Every expectation below was measured against the installed SDKs before being
 * written (probe: construct the error, print `name`, `constructor.name`, `status`,
 * `statusCode`, `cause.code`). Three findings make the naive `err.status` matcher
 * WRONG, and each has its own test:
 *
 *   1. `cohere-ai` exposes `statusCode`, NOT `status` — a status-only matcher
 *      classifies EVERY Cohere HTTP failure as terminal, so a Cohere brownout would
 *      be neither retried nor counted.
 *   2. `openai` / `@anthropic-ai/sdk` connection failures carry `status: undefined`
 *      and put the Node code in the CAUSE chain (`err.cause.code`), not on `err.code`.
 *   3. `err.name` is the literal string `"Error"` on every openai/anthropic error —
 *      the class identity lives only on `constructor.name`.
 *
 * These are exactly the "unknown shape → terminal silently disables both retry and
 * the breaker" blind spot EC-3 predicted. T1.2's `unclassified` counter makes the
 * residue visible; these tests remove the part we can see today.
 */
describe('classifyExternalFailure — real vendor error objects (EC-3)', () => {
  it('test_classify_finds_the_status_on_a_real_openai_error', () => {
    expect(classifyExternalFailure(OpenAIAPIError.generate(503, {}, 'boom', new Headers()))).toBe('retryable');
    expect(classifyExternalFailure(OpenAIAPIError.generate(429, {}, 'slow', new Headers()))).toBe('retryable');
    expect(classifyExternalFailure(OpenAIAPIError.generate(401, {}, 'nope', new Headers()))).toBe('terminal');
  });

  it('test_classify_finds_the_status_on_a_real_anthropic_error', () => {
    expect(classifyExternalFailure(AnthropicAPIError.generate(503, {}, 'boom', new Headers()))).toBe('retryable');
    expect(classifyExternalFailure(AnthropicAPIError.generate(403, {}, 'nope', new Headers()))).toBe('terminal');
  });

  it('test_classify_finds_the_status_on_a_real_cohere_error_despite_the_statusCode_field', () => {
    // Finding (1). `CohereError` declares `readonly statusCode?: number` — there is no
    // `status` field at all. Without this branch a Cohere outage is invisible to both
    // the retry policy and the breaker.
    expect(classifyExternalFailure(new CohereError({ message: 'boom', statusCode: 503 }))).toBe('retryable');
    expect(classifyExternalFailure(new CohereError({ message: 'slow', statusCode: 429 }))).toBe('retryable');
    expect(classifyExternalFailure(new CohereError({ message: 'no', statusCode: 401 }))).toBe('terminal');
  });

  it('test_classify_finds_the_network_code_in_the_vendor_cause_chain', () => {
    // Finding (2). `status` is undefined on these; the signal is one level down.
    const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    expect(classifyExternalFailure(new OpenAIConnectionError({ message: 'conn', cause: reset }))).toBe('retryable');
    expect(classifyExternalFailure(new AnthropicConnectionError({ message: 'conn', cause: reset }))).toBe('retryable');
  });

  it('test_classify_treats_a_vendor_timeout_as_retryable', () => {
    // `CohereTimeoutError` carries neither a status nor a code — only its class name.
    expect(classifyExternalFailure(new CohereTimeoutError('timed out'))).toBe('retryable');
    const domTimeout = new Error('timed out');
    domTimeout.name = 'TimeoutError';
    expect(classifyExternalFailure(domTimeout)).toBe('retryable');
  });

  it('test_classify_honours_the_anthropic_explicit_retryable_error', () => {
    // The vendor states outright that this opts into its retry policy; disagreeing
    // with the vendor about its own error would be us guessing.
    expect(classifyExternalFailure(new AnthropicRetryableError('please retry'))).toBe('retryable');
  });

  it('test_classify_returns_terminal_for_a_real_vendor_user_abort', () => {
    // Finding (3): `.name` is "Error" on these, so the abort check MUST look at the
    // class identity. Getting this wrong would let T0.2's deadline abort be retried
    // and counted toward opening the circuit.
    expect(classifyExternalFailure(new OpenAIAbortError())).toBe('terminal');
    expect(classifyExternalFailure(new AnthropicAbortError())).toBe('terminal');
  });

  it('test_vendor_error_shapes_have_not_drifted', () => {
    // Drift guard: the branches above exist BECAUSE of these exact field placements.
    // If an SDK upgrade moves them, this fails loudly here instead of silently
    // degrading the classifier to "terminal" in production.
    const cohere = new CohereError({ message: 'x', statusCode: 503 });
    expect(cohere).not.toHaveProperty('status');
    expect(cohere.statusCode).toBe(503);

    const openaiConn = new OpenAIConnectionError({
      message: 'x',
      cause: Object.assign(new Error('r'), { code: 'ECONNRESET' }),
    });
    expect(openaiConn.status).toBeUndefined();
    expect((openaiConn.cause as { code?: string } | undefined)?.code).toBe('ECONNRESET');
    expect(openaiConn.name).toBe('Error'); // NOT 'APIConnectionError'
    expect(openaiConn.constructor.name).toBe('APIConnectionError');
  });

  it('test_openai_sdk_default_retry_count_has_not_drifted', () => {
    // v9-M3 review F-tests-3. The declared attempt budget
    // (`packages/api/tests/integration/resilience/attempt-budget.test.ts`) is
    // `in-call layer × VENDOR SDK attempts`, and after ADR D5 removed our layer the
    // vendor factor is the ONLY multiplier left. It was written there as a hand-copied
    // literal with a source comment — a citation, not a check, so an SDK upgrade that
    // changed the default would have left a declared budget quietly wrong.
    //
    // Asserted against the INSTALLED client rather than against a comment. The value is
    // `maxRetries ?? 2` (`openai/client.js:159`); total attempts = 1 + maxRetries.
    const client = new OpenAI({ apiKey: 'sk-not-used-no-request-is-made' });
    expect(client.maxRetries).toBe(2);
  });
});

/**
 * EC-3, second half — the default branch must be DISTINGUISHABLE from a real match.
 *
 * `classifyExternalFailure` returns `terminal` both for "this is definitely a 401" and
 * for "I have no idea what this is". Those are very different facts: the first is a
 * correct decision, the second is a blind spot that suppresses BOTH retry and breaker
 * counting — strictly worse than the pre-milestone behaviour, where every non-abort
 * failure was retried. `explainExternalFailure` exposes which one happened so T1.2 can
 * count the blind spot as a distinct `unclassified` outcome instead of letting it be
 * silent (`error-handling.md § 5` names the silent swallow as the anti-pattern).
 */
describe('explainExternalFailure — the classifier says whether it actually matched', () => {
  it('reports matched=true for every shape a rule recognises', () => {
    for (const err of [
      { status: 503 },
      { status: 401 },
      { statusCode: 429 },
      { code: 'ECONNRESET' },
      Object.assign(new Error('x'), { name: 'AbortError' }),
      Object.assign(new Error('x'), { name: 'TimeoutError' }),
    ]) {
      expect(explainExternalFailure(err).matched, JSON.stringify(err)).toBe(true);
    }
  });

  it('reports matched=false for a shape no rule recognises', () => {
    for (const err of [null, undefined, 'a string', {}, new Error('plain')]) {
      const explained = explainExternalFailure(err);
      expect(explained.matched, JSON.stringify(err)).toBe(false);
      // ...while still yielding the safe class, so no caller has to handle a third value.
      expect(explained.class).toBe('terminal');
    }
  });

  it('classifyExternalFailure and explainExternalFailure never disagree', () => {
    // DRY made testable: one rule set, two views of it. If these ever diverge, the
    // second implementation has been introduced by accident.
    for (const err of [
      { status: 500 }, { status: 404 }, { statusCode: 503 }, { code: 'EAI_AGAIN' },
      null, 'x', {}, new Error('plain'), Object.assign(new Error('a'), { name: 'AbortError' }),
    ]) {
      expect(classifyExternalFailure(err)).toBe(explainExternalFailure(err).class);
    }
  });
});

/**
 * EC-3, third half — the status may be one level DOWN, inside a wrapper.
 *
 * `LlmProviderError` / `EmbedderError` wrap the vendor error in `cause`
 * (`llm-providers/types.ts:84-94`), and that wrapper is what actually reaches the API
 * handler — the raw vendor error never does. A classifier that reads the status only
 * off the top-level object therefore sees NOTHING on every real provider failure the
 * pipeline surfaces, and defaults every one of them to `terminal`: not retried, not
 * counted, and indistinguishable from a genuine 401.
 */
describe('classifyExternalFailure — status inside a wrapper cause chain', () => {
  class WrapperError extends Error {
    override readonly name = 'LlmProviderError';
    constructor(message: string, override readonly cause?: unknown) {
      super(message);
    }
  }

  it('finds a vendor status wrapped one level down', () => {
    expect(classifyExternalFailure(new WrapperError('openai chat failed', { status: 503 }))).toBe('retryable');
    expect(classifyExternalFailure(new WrapperError('openai chat failed', { status: 401 }))).toBe('terminal');
    expect(explainExternalFailure(new WrapperError('x', { status: 401 })).matched).toBe(true);
  });

  it('finds a REAL wrapped vendor error, as the pipeline actually surfaces it', () => {
    expect(
      classifyExternalFailure(new WrapperError('chat failed', OpenAIAPIError.generate(503, {}, 'boom', new Headers()))),
    ).toBe('retryable');
    expect(
      classifyExternalFailure(new WrapperError('embed failed', new CohereError({ message: 'boom', statusCode: 503 }))),
    ).toBe('retryable');
    expect(
      classifyExternalFailure(new WrapperError('chat failed', OpenAIAPIError.generate(403, {}, 'no', new Headers()))),
    ).toBe('terminal');
  });

  it('a wrapper around an abort is still terminal', () => {
    // Otherwise T0.2's deadline, wrapped by a provider, would be retried and counted.
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(classifyExternalFailure(new WrapperError('chat failed', abort))).toBe('terminal');
    expect(explainExternalFailure(new WrapperError('chat failed', abort)).matched).toBe(true);
  });

  it('a wrapper around nothing recognisable is still unmatched', () => {
    expect(explainExternalFailure(new WrapperError('chat failed', new Error('mystery'))).matched).toBe(false);
  });
});
