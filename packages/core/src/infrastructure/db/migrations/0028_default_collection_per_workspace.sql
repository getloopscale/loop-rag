-- Só existia UMA coleção padrão em toda a plataforma.
--
-- `collections_one_default` é um índice único PARCIAL sobre `(is_default)` com
-- `WHERE is_default = true`. Sem a coluna de workspace na chave, o predicado
-- admite exatamente uma linha na tabela inteira: o primeiro cliente que marcar
-- uma coleção como padrão impede todos os outros de terem a sua.
--
-- Medido nesta base, com a cadeia completa aplicada:
--
--   INSERT ... ('c-a','ws-a','padrao',true)  -> ok
--   INSERT ... ('c-b','ws-b','padrao',true)  -> ERROR: duplicate key value
--                                               violates "collections_one_default"
--                                               Key (is_default)=(t) already exists
--
-- Não é vazamento: nenhum cliente vê o dado do outro. É acoplamento — o segundo
-- em diante fica sem uma capacidade por causa do primeiro, e a mensagem de erro
-- ainda confirma que a chave existe em algum lugar.
--
-- A INTENÇÃO SEMPRE FOI POR INQUILINO. O índice irmão, declarado duas linhas
-- abaixo no mesmo `schema.ts`, já traz a coluna e o comentário dizendo por quê:
--
--   /* r4-api-workspace-isolation — name is unique PER WORKSPACE, not globally,
--      so two workspaces can each have a collection named the same. */
--   workspaceName: uniqueIndex('collections_workspace_name')
--     .on(table.workspace_id, table.name)
--
-- A migration de isolamento consertou o índice de NOME e passou ao lado do de
-- PADRÃO. Este arquivo termina o mesmo trabalho.
--
-- Alargar índice único nunca cria colisão: toda linha única sob a chave antiga
-- continua única sob a nova. Forward-only, sem janela de escrita.
--
-- @see 0003_workspace_isolation.sql — onde o irmão foi corrigido
-- @see 0027_rls_fail_closed.sql — as policies que tornam o escopo explícito

DROP INDEX IF EXISTS "collections_one_default";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "collections_one_default"
  ON "collections" USING btree ("workspace_id","is_default")
  WHERE is_default = true;
