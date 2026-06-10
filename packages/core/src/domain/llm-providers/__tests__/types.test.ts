import { describe, expect, it } from 'vitest';

import { LlmProviderError } from '../types.js';
import type { GenerateOptions, LlmProvider, LlmResponse, Message } from '../types.js';

describe('LlmProvider types (R1.5 T1.1)', () => {
  it('Message_role_union_exhaustive_3_variants', () => {
    const sys: Message = { role: 'system', content: 'You are helpful' };
    const usr: Message = { role: 'user', content: 'hi' };
    const ast: Message = { role: 'assistant', content: 'hello' };
    expect(sys.role).toBe('system');
    expect(usr.role).toBe('user');
    expect(ast.role).toBe('assistant');
  });

  it('GenerateOptions_all_fields_optional', () => {
    const empty: GenerateOptions = {};
    const full: GenerateOptions = {
      model: 'gpt-4o-mini',
      temperature: 0.7,
      maxTokens: 1024,
      signal: new AbortController().signal,
    };
    expect(empty).toEqual({});
    expect(full.model).toBe('gpt-4o-mini');
  });

  it('LlmResponse_finishReason_mirrors_openai_canonical', () => {
    const r: LlmResponse = { text: 'hello', finishReason: 'stop' };
    expect(r.finishReason).toBe('stop');
    const lengthFinished: LlmResponse = { text: '', finishReason: 'length' };
    expect(lengthFinished.finishReason).toBe('length');
  });

  it('LlmProviderError_mirrors_EmbedderError_shape', () => {
    const cause = new Error('original');
    const err = new LlmProviderError('rate limited', cause, { status: 429 });
    expect(err.name).toBe('LlmProviderError');
    expect(err.message).toBe('rate limited');
    expect(err.cause).toBe(cause);
    expect(err.context).toEqual({ status: 429 });
    expect(err).toBeInstanceOf(Error);
  });

  it('LlmProvider_interface_minimum_generate_method', () => {
    const p: LlmProvider = {
      async generate(_msgs: Message[]) {
        return { text: 'ok', finishReason: 'stop' };
      },
    };
    expect(typeof p.generate).toBe('function');
    expect(p.dispose).toBeUndefined();
  });
});
