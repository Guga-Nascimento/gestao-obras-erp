-- Orçamento: restrições de valor, imutabilidade da revisão aprovada, RLS e privilégios.

ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_revisao_positiva" CHECK ("revisao" >= 1);
--> statement-breakpoint
-- Aprovação sempre registra responsável e data; rascunho nunca tem aprovação.
ALTER TABLE "orcamento" ADD CONSTRAINT "orcamento_aprovacao_coerente" CHECK (
  ("status" = 'RASCUNHO' AND "aprovado_por" IS NULL AND "aprovado_em" IS NULL AND "substituido_em" IS NULL)
  OR ("status" = 'APROVADO' AND "aprovado_por" IS NOT NULL AND "aprovado_em" IS NOT NULL AND "substituido_em" IS NULL)
  OR ("status" = 'SUBSTITUIDO' AND "aprovado_por" IS NOT NULL AND "aprovado_em" IS NOT NULL AND "substituido_em" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "orcamento_etapa" ADD CONSTRAINT "orcamento_etapa_nome_tamanho" CHECK (char_length("nome") BETWEEN 1 AND 120);
--> statement-breakpoint
ALTER TABLE "orcamento_etapa" ADD CONSTRAINT "orcamento_etapa_ordem_positiva" CHECK ("ordem" >= 1);
--> statement-breakpoint
ALTER TABLE "orcamento_item" ADD CONSTRAINT "orcamento_item_textos" CHECK (char_length("descricao") BETWEEN 1 AND 200 AND char_length("unidade") BETWEEN 1 AND 20);
--> statement-breakpoint
ALTER TABLE "orcamento_item" ADD CONSTRAINT "orcamento_item_valores" CHECK ("ordem" >= 1 AND "quantidade" > 0 AND "preco_unitario_centavos" >= 0);
--> statement-breakpoint
-- O total do item é sempre quantidade x preço unitário, arredondado ao centavo com HALF_UP.
-- (round() sobre numeric arredonda meio para longe do zero; os valores nunca são negativos.)
-- A API calcula com inteiros; o banco recusa qualquer total que não confira.
ALTER TABLE "orcamento_item" ADD CONSTRAINT "orcamento_item_total_exato" CHECK ("total_centavos" = round("quantidade" * "preco_unitario_centavos"));
--> statement-breakpoint

CREATE FUNCTION eh_admin(p_empresa uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM membro m
    WHERE m.empresa_id = p_empresa AND m.usuario_id = app_usuario_id() AND m.papel = 'ADMIN'
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION eh_admin(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION eh_admin(uuid) TO gestao_app;
--> statement-breakpoint

-- Imutabilidade da revisão. Depois de aprovada, a única alteração aceita na linha do
-- orçamento é a passagem APROVADO -> SUBSTITUIDO, sem tocar em mais nada.
CREATE FUNCTION orcamento_protege_revisao() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.empresa_id <> OLD.empresa_id OR NEW.obra_id <> OLD.obra_id OR NEW.revisao <> OLD.revisao THEN
    RAISE EXCEPTION 'orcamento: empresa, obra e numero da revisao nao podem ser alterados';
  END IF;

  IF OLD.status = 'RASCUNHO' THEN
    IF NEW.status NOT IN ('RASCUNHO', 'APROVADO') THEN
      RAISE EXCEPTION 'orcamento: rascunho so pode continuar rascunho ou ser aprovado';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'APROVADO' AND NEW.status = 'SUBSTITUIDO'
     AND (to_jsonb(NEW) - 'status' - 'substituido_em') = (to_jsonb(OLD) - 'status' - 'substituido_em') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'orcamento: revisao aprovada e imutavel';
END
$$;
--> statement-breakpoint
CREATE TRIGGER orcamento_protege_revisao BEFORE UPDATE ON "orcamento"
  FOR EACH ROW EXECUTE FUNCTION orcamento_protege_revisao();
--> statement-breakpoint

-- Etapas e itens só podem ser incluídos, alterados ou removidos enquanto o orçamento é rascunho.
CREATE FUNCTION orcamento_conteudo_so_em_rascunho() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status status_orcamento;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT status INTO v_status FROM orcamento WHERE id = OLD.orcamento_id;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'orcamento: revisao aprovada e imutavel';
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT status INTO v_status FROM orcamento WHERE id = NEW.orcamento_id;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'orcamento: revisao aprovada e imutavel';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
--> statement-breakpoint
CREATE TRIGGER orcamento_etapa_so_em_rascunho BEFORE INSERT OR UPDATE OR DELETE ON "orcamento_etapa"
  FOR EACH ROW EXECUTE FUNCTION orcamento_conteudo_so_em_rascunho();
--> statement-breakpoint
CREATE TRIGGER orcamento_item_so_em_rascunho BEFORE INSERT OR UPDATE OR DELETE ON "orcamento_item"
  FOR EACH ROW EXECUTE FUNCTION orcamento_conteudo_so_em_rascunho();
--> statement-breakpoint

ALTER TABLE "orcamento" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "orcamento_etapa" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "orcamento_item" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Leitura: qualquer membro da empresa do contexto. Escrita: somente ADMIN dessa empresa.
CREATE POLICY orcamento_leitura ON "orcamento" FOR SELECT TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_membro(empresa_id));
--> statement-breakpoint
CREATE POLICY orcamento_inclusao ON "orcamento" FOR INSERT TO gestao_app
  WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
CREATE POLICY orcamento_alteracao ON "orcamento" FOR UPDATE TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id))
  WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint

CREATE POLICY orcamento_etapa_leitura ON "orcamento_etapa" FOR SELECT TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_membro(empresa_id));
--> statement-breakpoint
CREATE POLICY orcamento_etapa_inclusao ON "orcamento_etapa" FOR INSERT TO gestao_app
  WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
CREATE POLICY orcamento_etapa_alteracao ON "orcamento_etapa" FOR UPDATE TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id))
  WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
CREATE POLICY orcamento_etapa_exclusao ON "orcamento_etapa" FOR DELETE TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint

CREATE POLICY orcamento_item_leitura ON "orcamento_item" FOR SELECT TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_membro(empresa_id));
--> statement-breakpoint
CREATE POLICY orcamento_item_inclusao ON "orcamento_item" FOR INSERT TO gestao_app
  WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
CREATE POLICY orcamento_item_alteracao ON "orcamento_item" FOR UPDATE TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id))
  WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint
CREATE POLICY orcamento_item_exclusao ON "orcamento_item" FOR DELETE TO gestao_app
  USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id));
--> statement-breakpoint

-- Sem DELETE em orcamento: revisões não são apagadas.
GRANT SELECT, INSERT, UPDATE ON "orcamento" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "orcamento_etapa", "orcamento_item" TO gestao_app;
