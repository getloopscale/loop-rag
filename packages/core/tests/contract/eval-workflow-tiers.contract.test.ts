/**
 * M10 T4.1 — trava a separação de tiers do `eval.yml`.
 *
 * ── Por que um teste, e não confiança no comentário do YAML ─────────────────────────
 * A ADR D5 decidiu que o tier determinístico gateia PR e o de juiz não. Essa decisão vive
 * hoje em duas linhas de `if:` e num comentário. Um refactor futuro que "simplificasse" o
 * workflow devolveria o custo de token e o não-determinismo ao caminho crítico do PR — e
 * a primeira falha espúria faria alguém desligar o gate inteiro.
 *
 * Este teste é o que impede isso de acontecer em silêncio. Ele afirma o **contrato**, não
 * a formatação: quais gatilhos existem, e qual job pode vê-los.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const WORKFLOW = join(__dirname, '..', '..', '..', '..', '.github', 'workflows', 'eval.yml');

function workflow(): string {
  return readFileSync(WORKFLOW, 'utf8');
}

describe('separação de tiers do eval.yml (M10 T4.1, ADR D5)', () => {
  it('test_o_workflow_esta_ativo_e_nao_e_mais_reference', () => {
    // O arquivo existir com esse nome É a ativação: um `.reference` não é parseado.
    expect(() => workflow()).not.toThrow();
  });

  it('test_job_deterministico_nao_referencia_segredo_de_llm', () => {
    const yml = workflow();
    const det = yml.slice(yml.indexOf('  deterministic:'), yml.indexOf('  judge:'));

    // Se o tier de PR passar a exigir chave, ele deixa de ser barato e determinístico —
    // e volta a ser o tipo de gate que as referências excluíram do CI (0/14 e 0/8).
    expect(det).not.toMatch(/OPENAI_API_KEY/u);
    expect(det).not.toMatch(/secrets\./u);
  });

  it('test_job_deterministico_nao_sobe_banco', () => {
    const yml = workflow();
    const det = yml.slice(yml.indexOf('  deterministic:'), yml.indexOf('  judge:'));

    // EC-9: "sem chave" não é o mesmo que "sem custo". Um service container de Postgres no
    // caminho crítico do PR é custo e superfície de flake que este tier não deve ter.
    expect(det).not.toMatch(/services:/u);
    expect(det).not.toMatch(/pgvector/u);
  });

  it('measures with the real embedder in the scheduled tier', () => {
    const yml = workflow();
    const step = yml.slice(yml.indexOf('tier medido (LLM real)'), yml.indexOf('sem chave configurada'));

    expect(step).toMatch(/LOOPRAG_EVAL_EMBEDDER: openai/u);
  });

  it('test_job_de_juiz_nao_dispara_em_pull_request', () => {
    const yml = workflow();
    const judge = yml.slice(yml.indexOf('  judge:'));

    // A guarda vive no `if:` por `github.event_name`, e não apenas na ausência do gatilho:
    // assim a intenção fica NO ARQUIVO, e acrescentar `pull_request` depois não basta para
    // trazer o custo de volta.
    expect(judge).toMatch(/github\.event_name == 'schedule'/u);
    expect(judge).toMatch(/github\.event_name == 'workflow_dispatch'/u);
  });

  it('test_ausencia_de_chave_avisa_em_vez_de_passar_calado', () => {
    const yml = workflow();

    // Um tier que pula sem dizer nada é indistinguível de um que passou — exatamente o
    // defeito da #183 numa forma nova.
    expect(yml).toMatch(/::warning::OPENAI_API_KEY ausente/u);
  });

  it('test_o_gate_de_PR_roda_o_contrato_do_golden_set', () => {
    const yml = workflow();
    const det = yml.slice(yml.indexOf('  deterministic:'), yml.indexOf('  judge:'));

    // Sem isto, o golden set versionado poderia apodrecer sem ninguém notar até a próxima
    // medição — e a próxima medição é justamente quando não se quer descobrir isso.
    expect(det).toMatch(/pnpm --filter looprag-core test/u);
  });
});
