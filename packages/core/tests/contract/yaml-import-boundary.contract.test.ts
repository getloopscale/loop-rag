/**
 * Repository-shape contract: the safe-yaml facade is the ONLY js-yaml importer (issue #128).
 *
 * Defense in depth over the `no-restricted-imports` ban, never a substitute for it (ADR D6).
 * A lint rule is skippable (`--no-verify`) and its config is editable in the same PR that
 * adds the violation it would have caught; a property this load-bearing deserves an
 * assertion that rides with the test suite.
 *
 * It also covers ground the lint pass cannot reach: `packages/api/{scripts,eval,dogfood}`
 * are never handed to eslint by that package's lint script, so for those directories this
 * test is the ONLY guard. `dogfood/` in particular is an active, growing surface.
 *
 * Enumeration uses `node:fs` recursion, copying the house contract-test walker — this
 * package declares no glob library and the plan adds no dependency (parsimony rungs 2/4).
 *
 * This file must never IMPORT js-yaml (the T4.1 ban reaches `tests/` with no exemption).
 * It only matches the module name as a string, and builds the pattern from a constant so
 * it cannot match itself — a self-match would be vacuity of the inverse kind, always red.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const PACKAGES = join(REPO_ROOT, 'packages');

/** The single sanctioned importer. Named once so relocating the facade is a one-line edit. */
const FACADE = 'packages/core/src/domain/yaml/safe-yaml.ts';

/**
 * Montado a partir de uma constante para que o proprio fonte deste arquivo nao satisfaca o
 * padrao — inclusive nos COMENTARIOS. Escrever o especificador literal em qualquer lugar
 * deste arquivo faz a guarda acusar a si mesma, e foi o que aconteceu duas vezes ao
 * endurece-la (#131): uma nos fixtures, outra num docblock que dava exemplo de import.
 *
 * O QUE A GUARDA COBRE — declarado honestamente. A versao anterior dizia "all four import
 * shapes are covered" e a decisao D3 do plano da #128 dizia "unreachable by construction". Nao
 * valia: `createRequire` com binding renomeado, `import` colado na aspa e subpath passavam
 * pelos DOIS mecanismos, e o primeiro era EXPLORAVEL — reabria DEFAULT_SCHEMA, o vetor do
 * GHSA-52cp-r559-cp3m.
 *
 * Hoje a guarda cobre: `from`, side-effect, dinamico, `require(` incluindo bindings
 * renomeados, com ou sem espaco, com ou sem subpath. O que ela NAO cobre, e nao pode:
 * carregamento por string montada em runtime (`require(['js','yaml'].join('-'))`) ou por
 * variavel. Isso exigiria analise de fluxo, nao correspondencia de padrao. A guarda barra
 * as formas ESCREVIVEIS por quem nao esta tentando burlar — e uma regressao acidental e o
 * risco que ela existe para cobrir.
 */
const MODULE = 'js-yaml';
const IMPORT_RE = new RegExp(
  // `require\w*\(` e nao `require\(`: um binding renomeado (`require_`, `require2`) via
  //   `createRequire` escapava do literal — a evasao EXPLORAVEL do #131, que reabria
  //   DEFAULT_SCHEMA sem falhar lint, teste, typecheck nem runtime.
  // `\s*` e nao `\s+`: `import` colado na aspa e JS valido e passava por um caractere.
  // subpath opcional: hoje barrado pelo `exports` map de um pacote de TERCEIRO — a
  //   guarda nao pode depender disso.
  String.raw`(?:from\s*|require\w*\(\s*|import\(\s*|import\s*)['"]${MODULE}(?:/[^'"]*)?['"]`,
  'u',
);

/**
 * Directories scanned per package. `dogfood` is included deliberately: it is unreachable
 * by every package's lint script, so omitting it would leave the one uncovered directory
 * that this whole slice exists to make impossible.
 */
const DENIED = new Set([
  'node_modules',
  'dist',
  '.git',
  'coverage',
  '.pnpm-store',
  'references', // .claude/knowledge-base/references — codigo de estudo de terceiros
]);

/** `.ts` sozinho deixava de fora `.mts`, `.cts`, `.js`, `.mjs` e `.tsx`. */
const MODULE_FILE = /\.(?:m|c)?[jt]sx?$/u;

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (DENIED.has(entry) || entry.startsWith('.pnpm')) continue;
    const abs = join(dir, entry);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue; // symlink quebrado nao derruba a guarda
    }
    if (st.isDirectory()) out.push(...tsFiles(abs));
    else if (MODULE_FILE.test(abs)) out.push(abs);
  }
  return out;
}

/**
 * DENYLIST a partir da RAIZ, nao allowlist de subdiretorios (#131, evasao D).
 *
 * O allowlist `['src','tests','scripts','eval','dogfood']` com raiz em `packages/` falhava
 * ABERTO: ficavam de fora os `vitest.*.config.ts` e `eslint.config.ts` de cada pacote,
 * os configs da raiz do repo e QUALQUER diretorio novo. Um allowlist protege o que alguem
 * lembrou de listar; uma denylist protege tudo menos o que se decidiu excluir — e so a
 * segunda postura e fail-closed, que e a do resto deste slice.
 */
function scannedFiles(): string[] {
  return tsFiles(REPO_ROOT);
}

/**
 * NAO remove mais comentarios — e a remocao era o buraco (#131, evasao B).
 *
 * `stripComments` era regex, nao lexer: um `//` DENTRO de uma string (`'https://x'`)
 * truncava o resto da linha e o import sumia. Simetricamente, um `/*` dentro de string
 * engolia ate o proximo fechamento. Medido na issue: um `import()` real na mesma linha de
 * uma URL passava pela guarda inteira.
 *
 * A troca e deliberada e assimetrica: o custo de um falso POSITIVO e um import comentado
 * que reprova o teste — e um import comentado do modulo merece reprovar de qualquer forma,
 * porque e um convite para alguem descomentar. O custo de um falso NEGATIVO e o parse
 * inseguro em producao. Escrever um lexer de JS aqui seria reimplementar o parser (Regra 9)
 * para comprar o lado errado dessa troca.
 */
function stripComments(source: string): string {
  return source;
}

describe('yaml import boundary', () => {
  const files = scannedFiles();

  it('scans a non-trivial slice of the repository', () => {
    // Anti-vacuity: a walker that silently matched nothing would make the assertion below
    // pass against an empty set, which is exactly the failure this slice exists to kill.
    expect(files.length).toBeGreaterThan(50);
  });

  it('finds the safe-yaml facade as the sole js-yaml importer', () => {
    const importers = files
      .filter((file) => IMPORT_RE.test(stripComments(readFileSync(file, 'utf8'))))
      .map((file) => relative(REPO_ROOT, file).split('\\').join('/'))
      .sort();

    // An exact set, never a count threshold: `toBeLessThan(2)` would pass on zero.
    expect(importers).toEqual([FACADE]);
  });
});

/**
 * #131 — MATRIZ DE EVASAO. Cada linha e uma forma de import que passava pelos DOIS
 * mecanismos (lint + esta guarda) e foi reproduzida com output real na issue.
 *
 * O docblock anterior afirmava que "all four import shapes are covered" e o ADR D3 dizia
 * que a propriedade valia "BY CONSTRUCTION". Nao valia: `createRequire` com binding
 * renomeado reabre `DEFAULT_SCHEMA` — o vetor do GHSA-52cp-r559-cp3m (splice de merge key)
 * e coercao de data — sem falhar lint, teste, typecheck nem runtime.
 *
 * Estes casos exercitam a LOGICA da guarda, nao o repo: exercita-la pelo repo exigiria
 * COMMITAR a evasao, que e o oposto do que a guarda existe para impedir.
 *
 * OS FIXTURES SAO MONTADOS A PARTIR DE `MODULE`, nunca escritos literalmente — a primeira
 * versao deste bloco usava o literal e fez ESTE arquivo ser detectado como importador,
 * quebrando o teste vizinho. E a mesma disciplina que o cabecalho do arquivo ja exigia.
 */
describe('yaml import boundary — matriz de evasao (#131)', () => {
  const detect = (src: string): boolean => IMPORT_RE.test(stripComments(src));
  const M = MODULE;

  const MUST_CATCH: readonly (readonly [string, string])[] = [
    ['createRequire com alias', `const y = require_('${M}');`],
    ['createRequire com alias (aspas duplas)', `const y = require2("${M}");`],
    ['import sem espaco (side-effect)', `import"${M}";`],
    ['import sem espaco (default)', `import x from"${M}";`],
    ['subpath', `import { load } from '${M}/dist/js-yaml.mjs';`],
    ['from-import', `import { load } from '${M}';`],
    ['side-effect', `import '${M}';`],
    ['dynamic', `const y = await import('${M}');`],
    ['require literal', `const y = require('${M}');`],
  ];

  for (const [name, src] of MUST_CATCH) {
    it(`test_guarda_pega: ${name}`, () => {
      expect(detect(src)).toBe(true);
    });
  }

  it('test_barra_dupla_dentro_de_string_nao_esconde_o_import', () => {
    expect(detect(`const u = 'https://x'; const y = await import('${M}');`)).toBe(true);
  });

  it('test_bloco_de_comentario_dentro_de_string_nao_esconde_o_import', () => {
    expect(detect(`const u = '/*'; import { load } from '${M}';`)).toBe(true);
  });
});
