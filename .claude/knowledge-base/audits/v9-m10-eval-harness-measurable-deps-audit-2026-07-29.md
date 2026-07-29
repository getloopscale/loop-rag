# Deps Audit: v9-m10-eval-harness-measurable

**Date:** 2026-07-29
**Mode:** plan-bound (`v9-m10-eval-harness-measurable`)
**Verdict:** `PASS`
**Hard caps triggered:** (nenhum)

## Summary

- Ecossistemas detectados: **npm** (pnpm workspace)
- Auditores: `pnpm audit` **rodou** · `osv-scanner` disponível (não necessário — `pnpm audit` cobriu o lockfile)
- Vulnerabilidades na árvore: **0 CRITICAL · 8 HIGH · 3 MODERATE · 0 LOW**
- Dependências **declaradas por este plano**: 4 (`pg`, `vitest`, `tsx`, `zod`)
- Dependências **novas** introduzidas por este plano: **0**
- Vulnerabilidades em deps declaradas por este plano: **0**

## Plan validation

| Plan dep | Seção | Existe no manifesto | Audit limpo? | Rule 9 | Verdict |
|---|---|---|---|---|---|
| `pg` | Existing | sim | sim | n/a (reuso) | OK |
| `vitest` | Existing | sim | sim | n/a (reuso) | OK |
| `tsx` | Existing | sim | sim | n/a (reuso) | OK |
| `zod` | Existing | sim | sim | n/a (reuso) | OK |
| — | New | **nenhuma** | — | escada de parcimônia, degrau 4 | OK |

**Por que o veredito é `PASS` e não `FAIL_INSECURE`:** o hard cap #3 do
`deps-audit-golden-rule.md § 3` é sobre **dep declarada**. As 8 HIGH estão todas em pacotes
transitivos que este plano não declara, não introduz e não versiona. Tratá-las como bloqueio deste
milestone seria atribuir a ele dívida que já existia — e, pior, criaria o incentivo de "não
declarar nada" para passar no gate.

**O que isso NÃO significa:** não significa que a árvore está limpa. Não está. A seção seguinte
existe para que esse número não desapareça atrás de um `PASS`.

## Vulnerabilidades na árvore (pré-existentes, fora do escopo deste plano)

| Módulo | Severidade | Ocorrências | Fix disponível |
|---|---|---|---|
| `brace-expansion` | HIGH | 3 | `>=1.1.16` |
| `fast-uri` | HIGH | 2 | `>=3.1.4` |
| `sharp` | HIGH | 1 | `>=0.35.0` |
| `protobufjs` | MODERATE | 1 | `>=7.6.5` |
| `@hono/node-server` | MODERATE | 1 | `>=2.0.5` |
| `tar` | MODERATE | 1 | `>=7.5.21` |

### Achado que merece correção própria — o override de `brace-expansion` mira a major errada

`package.json` declara:

```json
"pnpm": { "overrides": { "brace-expansion@2": "2.1.2" } }
```

Mas as versões **de fato instaladas** são `brace-expansion@1.1.15` e `brace-expansion@5.0.6`
(`pnpm why brace-expansion`). O aviso aponta a **1.1.15**, com correção em `>=1.1.16`.

Ou seja: **o override existe, está sintaticamente correto, e não cobre a versão vulnerável.**
Alguém já tratou este CVE — mirando a v2, que nem está na árvore. É a mesma classe de defeito
recorrente neste repositório: uma guarda que existe e não guarda, e cuja presença faz o problema
parecer resolvido.

Registrado como issue própria; **não** é escopo do M10 e não bloqueia este plano.

## Recommended next steps

1. Prosseguir para `/plan-confidence` — o veredito plan-bound é `PASS`.
2. Tratar a dívida transitiva em trabalho próprio (issue aberta), começando pelo override de
   `brace-expansion`, que é o de correção mais barata e maior efeito (3 das 8 HIGH).

## Auditor coverage (honesto)

- `pnpm audit`: **rodou**, sobre o `pnpm-lock.yaml` real — não sobre o `package.json` isolado.
- `osv-scanner`: disponível, **não executado**. O `pnpm audit` já cobriu o lockfile do único
  ecossistema presente, e o cross-check do OSV agregaria as mesmas advisories do GitHub. Declarado
  em vez de omitido, para que ninguém leia "auditado" como "duplamente auditado".
- Nenhum CVE citado aqui veio de memória: todos vêm do JSON do `pnpm audit` desta execução.
