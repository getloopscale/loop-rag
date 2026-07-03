import { describe, expect, it, vi } from 'vitest';

import { selectWebSearch } from './web-search-selection.js';

describe('selectWebSearch (M3 T2.1)', () => {
  it('returns_adapter_when_key_set', () => {
    const ws = selectWebSearch({ env: { LOOPKNOWLEDGE_TAVILY_API_KEY: 'tvly-x' } });
    expect(ws).toBeDefined();
    expect(typeof ws?.search).toBe('function');
  });

  it('returns_undefined_when_key_unset', () => {
    expect(selectWebSearch({ env: {} })).toBeUndefined();
    expect(selectWebSearch()).toBeUndefined();
  });

  it('returns_undefined_when_key_empty', () => {
    expect(selectWebSearch({ env: { LOOPKNOWLEDGE_TAVILY_API_KEY: '' } })).toBeUndefined();
  });

  it('explicit_injection_wins', () => {
    const explicit = { search: () => Promise.resolve([]) };
    expect(selectWebSearch({ explicit, env: {} })).toBe(explicit);
  });

  it('builds_adapter_with_logger_wired', () => {
    // ADR D4 / M-1: when a logger is supplied it is threaded into the adapter
    // (the outage-observability path). The adapter is still returned.
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const ws = selectWebSearch({ env: { LOOPKNOWLEDGE_TAVILY_API_KEY: 'tvly-x' }, logger });
    expect(ws).toBeDefined();
    expect(typeof ws?.search).toBe('function');
  });
});
