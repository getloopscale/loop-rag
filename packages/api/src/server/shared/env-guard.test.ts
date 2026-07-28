/**
 * v9-M1 T1.1 — unit tests for the boot-environment guard.
 *
 * Negative cases assert the SPECIFIC typed error and its EXACT message
 * (rules/testing.md § 4.1) — never merely "it throws". The exact-match
 * assertions are what stop the message from drifting away from the
 * integration test that imports the same constant (T3.1).
 */
import { describe, expect, it } from 'vitest';

import {
  BootConfigError,
  MALFORMED_PG_URI_MESSAGE,
  MISSING_PG_URI_MESSAGE,
  NODE_VERSION_FLOOR,
  validateBootEnvironment,
} from './env-guard.js';

describe('validateBootEnvironment — refusal (negative cases)', () => {
  it('throws BootConfigError naming LOOPKNOWLEDGE_PG_URI when the variable is absent', () => {
    let caught: unknown;
    try {
      validateBootEnvironment({});
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BootConfigError);
    expect((caught as BootConfigError).message).toBe(MISSING_PG_URI_MESSAGE);
    expect((caught as BootConfigError).variable).toBe('LOOPKNOWLEDGE_PG_URI');
    expect((caught as BootConfigError).name).toBe('BootConfigError');
  });

  it('throws the same typed error when LOOPKNOWLEDGE_PG_URI is an empty string', () => {
    let caught: unknown;
    try {
      validateBootEnvironment({ LOOPKNOWLEDGE_PG_URI: '' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BootConfigError);
    expect((caught as BootConfigError).message).toBe(MISSING_PG_URI_MESSAGE);
  });

  it('throws a shape error naming both accepted prefixes when the URI is not postgres', () => {
    let caught: unknown;
    try {
      validateBootEnvironment({ LOOPKNOWLEDGE_PG_URI: 'mysql://x' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BootConfigError);
    expect((caught as BootConfigError).message).toBe(MALFORMED_PG_URI_MESSAGE);
    expect(MALFORMED_PG_URI_MESSAGE).toContain('postgres://');
    expect(MALFORMED_PG_URI_MESSAGE).toContain('postgresql://');
  });

  it('never echoes the value of LOOPKNOWLEDGE_PG_URI in the error (EC-12 — credentials)', () => {
    const secretUri = 'mysql://user:hunter2@h:3306/d';
    let caught: unknown;
    try {
      validateBootEnvironment({ LOOPKNOWLEDGE_PG_URI: secretUri });
    } catch (error) {
      caught = error;
    }

    const err = caught as BootConfigError;
    expect(err.message).not.toContain('hunter2');
    expect(err.message).not.toContain(secretUri);
    expect(JSON.stringify(err)).not.toContain('hunter2');
    expect(JSON.stringify(err)).not.toContain(secretUri);
  });
});

describe('validateBootEnvironment — ephemeral opt-in (fail-closed parsing)', () => {
  it.each(['true', '1'])('returns ephemeral when the flag is the literal %s', (raw) => {
    expect(validateBootEnvironment({ LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: raw })).toEqual({
      mode: 'ephemeral',
    });
  });

  it.each(['True', 'TRUE', 'yes', 'false', ' true', '1 '])(
    'fails closed (refuses to boot) when the flag is %j',
    (raw) => {
      expect(() =>
        validateBootEnvironment({ LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: raw }),
      ).toThrow(BootConfigError);
    },
  );
});

describe('validateBootEnvironment — persistent mode', () => {
  it('returns the URI when LOOPKNOWLEDGE_PG_URI is a well-formed connection string', () => {
    expect(validateBootEnvironment({ LOOPKNOWLEDGE_PG_URI: 'postgresql://u:p@h:5432/d' })).toEqual({
      mode: 'persistent',
      pgUri: 'postgresql://u:p@h:5432/d',
    });
  });

  it('accepts the postgres:// prefix as well as postgresql://', () => {
    expect(validateBootEnvironment({ LOOPKNOWLEDGE_PG_URI: 'postgres://u:p@h:5432/d' })).toEqual({
      mode: 'persistent',
      pgUri: 'postgres://u:p@h:5432/d',
    });
  });

  it('trims a trailing newline from the URI and returns the trimmed value (EC-3)', () => {
    expect(validateBootEnvironment({ LOOPKNOWLEDGE_PG_URI: 'postgresql://u:p@h:5432/d\n' })).toEqual({
      mode: 'persistent',
      pgUri: 'postgresql://u:p@h:5432/d',
    });
  });

  it('trims leading whitespace instead of reporting a confusing shape error (EC-3)', () => {
    expect(validateBootEnvironment({ LOOPKNOWLEDGE_PG_URI: '  postgresql://u:p@h:5432/d' })).toEqual({
      mode: 'persistent',
      pgUri: 'postgresql://u:p@h:5432/d',
    });
  });

  it('lets the ephemeral opt-in win when both the URI and the flag are set', () => {
    expect(
      validateBootEnvironment({
        LOOPKNOWLEDGE_PG_URI: 'postgresql://u:p@h:5432/d',
        LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: 'true',
      }),
    ).toEqual({ mode: 'ephemeral' });
  });
});

// ── #120 — o boot aceitava um Node abaixo do piso declarado ─────────────────────────
//
// O sintoma relatado era `TypeError: webidl.util.markAsUncloneable is not a function`,
// 8 crashes fatais no worker do droplet, com um boot posterior funcionando. A pista
// estava na intermitência: a máquina tinha TRÊS Node instalados via nvm (22.12.0,
// 22.18.0, 22.20.0) e cada boot pegava um. `undici@8.7` constrói o `CacheStorage`
// global no import e chama uma API interna do webidl que só existe do 22.18 em diante.
//
// `package.json` declara `engines.node: ">=22.19.0"` na raiz E em packages/api. Nada
// verificava. Um piso declarado e não verificado é uma promessa, não uma garantia — e a
// forma como ele falha é a pior possível: um TypeError dentro de uma dependência, sem
// nenhuma menção a versão de runtime, num processo que às vezes sobe.
//
// Não corrige o undici; converte um crash misterioso e intermitente numa recusa que
// NOMEIA a causa (Regra 8: falhe cedo, falhe claro; mesmo princípio da ADR 0008).
describe('validateBootEnvironment — piso de versão do Node (#120)', () => {
  const OK = { LOOPKNOWLEDGE_PG_URI: 'postgresql://u:p@h:5432/db' };

  it('test_recusa_boot_em_node_abaixo_do_piso_declarado', () => {
    expect(() => validateBootEnvironment(OK, { nodeVersion: 'v22.12.0' })).toThrow(BootConfigError);
  });

  it('test_a_recusa_nomeia_a_versao_encontrada_e_o_piso', () => {
    try {
      validateBootEnvironment(OK, { nodeVersion: 'v22.12.0' });
      expect.unreachable('deveria ter recusado');
    } catch (err) {
      const msg = (err as Error).message;
      // Sem isto o operador recebe "unsupported Node" e vai procurar onde, em qual
      // máquina, contra qual piso. As três informações têm de estar na mensagem.
      expect(msg).toContain('22.12.0');
      expect(msg).toContain('22.19.0');
      expect(msg.toLowerCase()).toContain('node');
    }
  });

  it('test_aceita_node_no_piso_exato_e_acima', () => {
    expect(validateBootEnvironment(OK, { nodeVersion: 'v22.19.0' }).mode).toBe('persistent');
    expect(validateBootEnvironment(OK, { nodeVersion: 'v22.22.2' }).mode).toBe('persistent');
    expect(validateBootEnvironment(OK, { nodeVersion: 'v24.0.0' }).mode).toBe('persistent');
  });

  it('test_modo_efemero_tambem_respeita_o_piso', () => {
    // O opt-in efêmero dispensa Postgres, não o runtime: o undici quebra igual.
    expect(() =>
      validateBootEnvironment({ LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL: 'true' }, { nodeVersion: 'v22.12.0' }),
    ).toThrow(BootConfigError);
  });
});

// Guarda contra deriva: a constante duplica `engines.node` por necessidade — ler o
// package.json em runtime a partir do `dist/` empacotado é frágil. Duplicar é aceitável;
// duplicar SEM travar as duas pontas no mesmo commit é como um piso vira ficção.
it('test_o_piso_no_codigo_bate_com_engines_node_do_package_json', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(
    readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
  ) as { engines?: { node?: string } };

  expect(pkg.engines?.node).toBe(`>=${NODE_VERSION_FLOOR}`);
});
