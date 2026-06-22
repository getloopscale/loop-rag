import { describe, expect, it } from 'vitest';

import { createJsonLogger } from './logger.js';

describe('createJsonLogger (T0.1)', () => {
  it('test_logger_info_emits_json_line_with_fields', () => {
    const lines: string[] = [];
    const log = createJsonLogger((l) => lines.push(l));
    log.info({ request_id: 'r1', status: 200 }, 'request');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({ level: 'info', msg: 'request', request_id: 'r1', status: 200 });
  });

  it('test_logger_levels_set_correct_level', () => {
    const lines: string[] = [];
    const log = createJsonLogger((l) => lines.push(l));
    log.warn({}, 'w');
    log.error({}, 'e');
    expect((JSON.parse(lines[0]!) as { level: string }).level).toBe('warn');
    expect((JSON.parse(lines[1]!) as { level: string }).level).toBe('error');
  });

  it('test_logger_handles_unserializable_obj', () => {
    const lines: string[] = [];
    const log = createJsonLogger((l) => lines.push(l));
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(() => log.info(circular, 'm')).not.toThrow();
    const parsed = JSON.parse(lines[0]!) as { level: string; msg: string; _logError?: string };
    expect(parsed.level).toBe('info');
    expect(parsed.msg).toBe('m');
    expect(parsed._logError).toBe('unserializable');
  });
});
