import { describe, expect, it } from 'vitest';

import {
  requestRoleRefusal,
  workerRoleRefusal,
  type RolePosture,
} from './db-role-guard.js';

const contained: RolePosture = {
  role: 'rag_app',
  superuser: false,
  bypassRls: false,
  workerMember: false,
  owner: false,
};

describe('requestRoleRefusal', () => {
  it('refuses a superuser request role and names the role to use instead', () => {
    const refusal = requestRoleRefusal({ ...contained, role: 'looprag', superuser: true });

    expect(refusal).toContain('"looprag"');
    expect(refusal).toContain('superuser');
    expect(refusal).toContain('LOOPRAG_PG_URI');
    expect(refusal).toContain('rag_app');
  });

  it('refuses a request role that holds BYPASSRLS', () => {
    const refusal = requestRoleRefusal({ ...contained, role: 'owner', bypassRls: true });

    expect(refusal).toContain('BYPASSRLS');
  });

  it('refuses the owner of the tables, which reads the passages of every workspace', () => {
    expect(requestRoleRefusal({ ...contained, role: 'looprag', owner: true })).toContain('owns the tables');
  });

  it('refuses the role of the worker, which reads every workspace', () => {
    expect(requestRoleRefusal({ ...contained, role: 'rag_worker', workerMember: true })).toContain('rag_worker');
  });

  it('accepts a request role that row level security binds', () => {
    expect(requestRoleRefusal(contained)).toBeUndefined();
  });
});

describe('workerRoleRefusal', () => {
  it('refuses a worker role that is not a member of rag_worker', () => {
    const refusal = workerRoleRefusal({ ...contained, role: 'looprag_owner' });

    expect(refusal).toContain('"looprag_owner"');
    expect(refusal).toContain('rag_worker');
    expect(refusal).toContain('LOOPRAG_PG_URI');
  });

  it('refuses a superuser worker role even when it is a member of rag_worker', () => {
    const refusal = workerRoleRefusal({ ...contained, superuser: true, workerMember: true });

    expect(refusal).toContain('superuser');
  });

  it('accepts a contained member of rag_worker', () => {
    expect(
      workerRoleRefusal({ ...contained, role: 'rag_worker', workerMember: true }),
    ).toBeUndefined();
  });
});
