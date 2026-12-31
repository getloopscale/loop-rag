import { describe, expect, it, vi } from 'vitest';

import { outliveLostConnection } from './lost-connection.js';

describe('outliveLostConnection', () => {
  it.each([
    ['the server ended it', Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' })],
    ['the driver found it closed', new Error('Connection terminated unexpectedly')],
  ])('logs a connection that broke: %s', (_how, error) => {
    const log = vi.fn();
    outliveLostConnection(log)(error);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(error.message));
  });

  it('throws any other error, which ends the process', () => {
    const log = vi.fn();
    const error = new Error('a defect');
    expect(() => outliveLostConnection(log)(error)).toThrow(error);
    expect(log).not.toHaveBeenCalled();
  });
});
