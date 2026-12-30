-- Gestão de acessos: convites de uso único com validade, alteração de papel, revogação,
-- proteção do último administrador, RLS e privilégios.
--
-- A aplicação continua SEM poder incluir vínculos em `membro` por conta própria: a inclusão
-- só acontece em criar_empresa (criador) e em aceitar_convite (convidado, com o token).
-- Alterar papel e remover vínculo passam a ser permitidos ao ADMIN da empresa do contexto,
-- e o gatilho abaixo garante, para qualquer caminho, que a empresa nunca fique sem ADMIN.

ALTER TABLE "convite" ADD CONSTRAINT "convite_coerente" CHECK (
  "email" = lower(btrim("email")) AND char_length("email") BETWEEN 3 AND 254
  AND char_length("token_hash") = 64
  AND "expira_em" > "criado_em"
  AND (("aceito_em" IS NULL) = ("aceito_por" IS NULL))
  AND (("revogado_em" IS NULL) = ("revogado_por" IS NULL))
  AND NOT ("aceito_em" IS NOT NULL AND "revogado_em" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "token_usado" ADD CONSTRAINT "token_usado_coerente" CHECK (char_length("hash") = 64 AND char_length("tipo") BETWEEN 1 AND 40);
--> statement-breakpoint

-- Último administrador. A trava na linha da empresa enfileira alterações simultâneas de
-- vínculos da mesma empresa: a segunda só confere depois de a primeira confirmar, e então
-- já enxerga o resultado dela. Duas pessoas não conseguem rebaixar uma à outra ao mesmo tempo.
CREATE FUNCTION membro_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM empresa WHERE id = OLD.empresa_id FOR UPDATE;
  IF TG_OP = 'UPDATE' AND (NEW.empresa_id <> OLD.empresa_id OR NEW.usuario_id <> OLD.usuario_id) THEN
    RAISE EXCEPTION 'membro: empresa e usuario nao podem ser alterados';
  END IF;
  IF OLD.papel = 'ADMIN' AND (TG_OP = 'DELETE' OR NEW.papel <> 'ADMIN') THEN
    IF NOT EXISTS (SELECT 1 FROM membro m WHERE m.empresa_id = OLD.empresa_id AND m.papel = 'ADMIN' AND m.usuario_id <> OLD.usuario_id) THEN
      RAISE EXCEPTION 'membro: ultimo administrador da empresa nao pode ser removido nem rebaixado';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER membro_protege BEFORE UPDATE OR DELETE ON "membro"
  FOR EACH ROW EXECUTE FUNCTION membro_protege();
--> statement-breakpoint

-- Convite: depois de criado só aceita o aceite ou a revogação, uma única vez.
CREATE FUNCTION convite_protege() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  livres text[] := ARRAY['aceito_por', 'aceito_em', 'revogado_por', 'revogado_em'];
BEGIN
  IF OLD.aceito_em IS NOT NULL OR OLD.revogado_em IS NOT NULL THEN
    RAISE EXCEPTION 'convite: aceito ou revogado e imutavel';
  END IF;
  IF (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
    RAISE EXCEPTION 'convite: registrado e imutavel; revogue e crie outro';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER convite_protege BEFORE UPDATE ON "convite"
  FOR EACH ROW EXECUTE FUNCTION convite_protege();
--> statement-breakpoint

-- Consulta de um convite pelo resumo do token, para a tela de aceite. Só para quem está
-- autenticado. Não devolve o e-mail convidado: diz apenas se é o do usuário.
CREATE FUNCTION convite_por_token(p_hash text)
RETURNS TABLE (empresa_nome text, papel papel_membro, valido boolean, email_confere boolean, ja_membro boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT e.nome,
         c.papel,
         (c.aceito_em IS NULL AND c.revogado_em IS NULL AND c.expira_em > clock_timestamp()),
         (lower(u.email) = c.email),
         EXISTS (SELECT 1 FROM membro m WHERE m.empresa_id = c.empresa_id AND m.usuario_id = u.id)
  FROM convite c
  JOIN empresa e ON e.id = c.empresa_id
  JOIN auth_user u ON u.id = app_usuario_id()
  WHERE c.token_hash = p_hash
$$;
--> statement-breakpoint

-- Aceite do convite: uso único, dentro da validade (relógio do servidor, conferido depois
-- da trava do convite) e somente pela conta do e-mail convidado. Devolve a situação:
--   ACEITO, INVALIDO (inexistente, expirado, revogado ou já usado), OUTRO_EMAIL, JA_MEMBRO.
CREATE FUNCTION aceitar_convite(p_hash text)
RETURNS TABLE (situacao text, empresa_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_usuario text := app_usuario_id();
  v_email text;
  v_nome text;
  v_convite convite%ROWTYPE;
BEGIN
  IF v_usuario IS NULL THEN
    RAISE EXCEPTION 'usuario nao identificado' USING ERRCODE = '42501';
  END IF;
  SELECT lower(u.email), u.name INTO v_email, v_nome FROM auth_user u WHERE u.id = v_usuario;

  SELECT * INTO v_convite FROM convite c WHERE c.token_hash = p_hash FOR UPDATE;
  IF NOT FOUND OR v_convite.aceito_em IS NOT NULL OR v_convite.revogado_em IS NOT NULL
     OR v_convite.expira_em <= clock_timestamp() THEN
    RETURN QUERY SELECT 'INVALIDO'::text, NULL::uuid;
    RETURN;
  END IF;
  IF v_email IS DISTINCT FROM v_convite.email THEN
    RETURN QUERY SELECT 'OUTRO_EMAIL'::text, NULL::uuid;
    RETURN;
  END IF;

  -- O convite é consumido de qualquer forma: não serve para uma segunda tentativa.
  UPDATE convite SET aceito_por = v_usuario, aceito_em = now() WHERE id = v_convite.id;
  IF EXISTS (SELECT 1 FROM membro m WHERE m.empresa_id = v_convite.empresa_id AND m.usuario_id = v_usuario) THEN
    RETURN QUERY SELECT 'JA_MEMBRO'::text, v_convite.empresa_id;
    RETURN;
  END IF;
  INSERT INTO membro (empresa_id, usuario_id, papel) VALUES (v_convite.empresa_id, v_usuario, v_convite.papel);
  INSERT INTO acesso_evento (empresa_id, tipo, descricao, usuario_id)
  VALUES (v_convite.empresa_id, 'CONVITE_ACEITO',
          v_nome || ' aceitou o convite e entrou na empresa como ' || CASE v_convite.papel WHEN 'ADMIN' THEN 'administrador' ELSE 'membro' END || '.',
          v_usuario);
  RETURN QUERY SELECT 'ACEITO'::text, v_convite.empresa_id;
END
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION convite_por_token(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aceitar_convite(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION convite_por_token(text) TO gestao_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION aceitar_convite(text) TO gestao_app;
--> statement-breakpoint

-- membro: o ADMIN da empresa do contexto altera papel e remove vínculos. Inclusão continua
-- restrita às funções. O privilégio de alteração cobre só a coluna do papel.
CREATE POLICY membro_alteracao ON "membro" FOR UPDATE TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id))
  WITH CHECK (empresa_id = app_empresa_id());
--> statement-breakpoint
CREATE POLICY membro_exclusao ON "membro" FOR DELETE TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
GRANT UPDATE ("papel"), DELETE ON "membro" TO gestao_app;
--> statement-breakpoint

-- convite e histórico de acessos: só o ADMIN da empresa do contexto lê e escreve.
ALTER TABLE "convite" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "acesso_evento" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY convite_leitura ON "convite" FOR SELECT TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
CREATE POLICY convite_inclusao ON "convite" FOR INSERT TO gestao_app
  WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
CREATE POLICY convite_alteracao ON "convite" FOR UPDATE TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id))
  WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
CREATE POLICY acesso_evento_leitura ON "acesso_evento" FOR SELECT TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
CREATE POLICY acesso_evento_inclusao ON "acesso_evento" FOR INSERT TO gestao_app
  WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "convite" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "acesso_evento" TO gestao_app;
--> statement-breakpoint

-- Tokens de confirmação usados: sem dado de empresa; a aplicação só inclui e consulta.
GRANT SELECT, INSERT ON "token_usado" TO gestao_app;
