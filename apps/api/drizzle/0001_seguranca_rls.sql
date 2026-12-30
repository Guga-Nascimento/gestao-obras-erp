-- Segurança do banco: isolamento entre empresas por RLS e privilégios mínimos da aplicação.
--
-- Papéis (criados em docker/postgres/initdb/01-papeis.sh):
--   gestao_migrator  dono das tabelas; executa somente as migrações.
--   gestao_app       usado pela API; não é dono, não é superusuário, não tem BYPASSRLS.
--
-- Contexto de cada transação da API (definido com set_config local):
--   app.usuario_id   usuário da sessão.
--   app.empresa_id   empresa pedida na rota (vazio em rotas sem empresa).

ALTER TABLE "obra" ADD CONSTRAINT "obra_nome_tamanho" CHECK (char_length("nome") BETWEEN 2 AND 120);
--> statement-breakpoint
ALTER TABLE "obra" ADD CONSTRAINT "obra_uf_formato" CHECK ("uf" IS NULL OR "uf" ~ '^[A-Z]{2}$');
--> statement-breakpoint
ALTER TABLE "obra" ADD CONSTRAINT "obra_datas_coerentes" CHECK ("data_inicio" IS NULL OR "data_previsao_termino" IS NULL OR "data_previsao_termino" >= "data_inicio");
--> statement-breakpoint
ALTER TABLE "obra" ADD CONSTRAINT "obra_cliente_so_em_execucao" CHECK ("cliente_nome" IS NULL OR "tipo" = 'EXECUCAO_CLIENTE');
--> statement-breakpoint
ALTER TABLE "empresa" ADD CONSTRAINT "empresa_nome_tamanho" CHECK (char_length("nome") BETWEEN 2 AND 120);
--> statement-breakpoint

CREATE FUNCTION app_usuario_id() RETURNS text
LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('app.usuario_id', true), '') $$;
--> statement-breakpoint

CREATE FUNCTION app_empresa_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('app.empresa_id', true), '')::uuid $$;
--> statement-breakpoint

-- Verifica o vínculo do usuário do contexto com a empresa. É SECURITY DEFINER para poder
-- ser usada dentro das políticas sem recursão (a própria tabela membro tem RLS).
CREATE FUNCTION eh_membro(p_empresa uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM membro m
    WHERE m.empresa_id = p_empresa AND m.usuario_id = app_usuario_id()
  )
$$;
--> statement-breakpoint

-- Cria a empresa e o vínculo ADMIN do criador de forma atômica. É o único caminho pelo qual
-- a aplicação consegue inserir em empresa e membro (não há GRANT de INSERT nessas tabelas).
CREATE FUNCTION criar_empresa(p_nome text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_usuario text := app_usuario_id();
  v_id uuid;
BEGIN
  IF v_usuario IS NULL THEN
    RAISE EXCEPTION 'usuario nao identificado' USING ERRCODE = '42501';
  END IF;
  INSERT INTO empresa (nome, criado_por) VALUES (btrim(p_nome), v_usuario) RETURNING id INTO v_id;
  INSERT INTO membro (empresa_id, usuario_id, papel) VALUES (v_id, v_usuario, 'ADMIN');
  RETURN v_id;
END
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION eh_membro(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION criar_empresa(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION eh_membro(uuid) TO gestao_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION criar_empresa(text) TO gestao_app;
--> statement-breakpoint

ALTER TABLE "empresa" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "membro" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "obra" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

-- empresa: o usuário só enxerga empresas às quais pertence.
CREATE POLICY empresa_leitura ON "empresa" FOR SELECT TO gestao_app
  USING (eh_membro(id));
--> statement-breakpoint

-- membro: o usuário vê os próprios vínculos e os vínculos da empresa do contexto,
-- desde que pertença a ela.
CREATE POLICY membro_leitura ON "membro" FOR SELECT TO gestao_app
  USING (usuario_id = app_usuario_id() OR (empresa_id = app_empresa_id() AND eh_membro(empresa_id)));
--> statement-breakpoint

-- obra: somente linhas da empresa do contexto, e somente se o usuário pertence a ela.
-- Vale para leitura, inclusão e alteração (USING e WITH CHECK).
CREATE POLICY obra_leitura ON "obra" FOR SELECT TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_membro(empresa_id));
--> statement-breakpoint
CREATE POLICY obra_inclusao ON "obra" FOR INSERT TO gestao_app
  WITH CHECK (empresa_id = app_empresa_id() AND eh_membro(empresa_id));
--> statement-breakpoint
CREATE POLICY obra_alteracao ON "obra" FOR UPDATE TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_membro(empresa_id))
  WITH CHECK (empresa_id = app_empresa_id() AND eh_membro(empresa_id));
--> statement-breakpoint

GRANT USAGE ON SCHEMA public TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth_user", "auth_session", "auth_account", "auth_verification" TO gestao_app;
--> statement-breakpoint
GRANT SELECT ON "empresa", "membro" TO gestao_app;
--> statement-breakpoint
-- Sem DELETE: obras não são excluídas; mudam de status.
GRANT SELECT, INSERT, UPDATE ON "obra" TO gestao_app;
