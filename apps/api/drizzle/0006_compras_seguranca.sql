-- Compras (fornecedores, solicitações e cotações): restrições, imutabilidade, RLS e privilégios.

ALTER TABLE "parceiro" ADD CONSTRAINT "parceiro_nome_tamanho" CHECK (char_length("nome") BETWEEN 2 AND 120);
--> statement-breakpoint
ALTER TABLE "solicitacao_compra" ADD CONSTRAINT "solicitacao_titulo_tamanho" CHECK (char_length("titulo") BETWEEN 1 AND 160);
--> statement-breakpoint
ALTER TABLE "solicitacao_compra" ADD CONSTRAINT "solicitacao_numero_positivo" CHECK ("numero" >= 1);
--> statement-breakpoint
-- Cancelamento sempre registra responsável, data e motivo.
ALTER TABLE "solicitacao_compra" ADD CONSTRAINT "solicitacao_cancelamento_coerente" CHECK (
  ("status" = 'CANCELADA' AND "cancelado_por" IS NOT NULL AND "cancelado_em" IS NOT NULL AND char_length(coalesce("motivo_cancelamento", '')) >= 5)
  OR ("status" <> 'CANCELADA' AND "cancelado_por" IS NULL AND "cancelado_em" IS NULL AND "motivo_cancelamento" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "solicitacao_item" ADD CONSTRAINT "solicitacao_item_valores" CHECK ("ordem" >= 1 AND "quantidade" > 0 AND "preco_referencia_centavos" >= 0);
--> statement-breakpoint
ALTER TABLE "cotacao" ADD CONSTRAINT "cotacao_valores" CHECK ("frete_centavos" >= 0 AND "desconto_centavos" >= 0 AND ("prazo_entrega_dias" IS NULL OR "prazo_entrega_dias" >= 0));
--> statement-breakpoint
-- Seleção sempre registra responsável, data, justificativa e os totais escolhidos.
ALTER TABLE "cotacao" ADD CONSTRAINT "cotacao_selecao_coerente" CHECK (
  ("status" = 'SELECIONADA' AND "selecionado_por" IS NOT NULL AND "selecionado_em" IS NOT NULL
     AND char_length(coalesce("justificativa_selecao", '')) >= 10
     AND "total_materiais_selecionado_centavos" IS NOT NULL AND "total_final_selecionado_centavos" IS NOT NULL
     AND "total_final_selecionado_centavos" = "total_materiais_selecionado_centavos" + "frete_centavos" - "desconto_centavos")
  OR ("status" <> 'SELECIONADA' AND "selecionado_por" IS NULL AND "selecionado_em" IS NULL
     AND "justificativa_selecao" IS NULL
     AND "total_materiais_selecionado_centavos" IS NULL AND "total_final_selecionado_centavos" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "cotacao_item" ADD CONSTRAINT "cotacao_item_valores" CHECK ("quantidade" > 0 AND "preco_unitario_centavos" >= 0);
--> statement-breakpoint
-- Mesma regra do orçamento: total = quantidade x preço, arredondado ao centavo com HALF_UP.
ALTER TABLE "cotacao_item" ADD CONSTRAINT "cotacao_item_total_exato" CHECK ("total_centavos" = round("quantidade" * "preco_unitario_centavos"));
--> statement-breakpoint

-- A solicitação só pode nascer de uma revisão aprovada (vigente ou já substituída), nunca de rascunho.
CREATE FUNCTION solicitacao_exige_orcamento_aprovado() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status status_orcamento;
BEGIN
  SELECT status INTO v_status FROM orcamento WHERE id = NEW.orcamento_id;
  IF v_status IS NULL OR v_status = 'RASCUNHO' THEN
    RAISE EXCEPTION 'solicitacao: exige revisao aprovada do orcamento';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER solicitacao_exige_orcamento_aprovado BEFORE INSERT ON "solicitacao_compra"
  FOR EACH ROW EXECUTE FUNCTION solicitacao_exige_orcamento_aprovado();
--> statement-breakpoint

-- Depois de cancelada ou com cotação selecionada, a solicitação não muda mais.
-- Empresa, obra, orçamento de referência e número nunca mudam.
CREATE FUNCTION solicitacao_protege() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.empresa_id <> OLD.empresa_id OR NEW.obra_id <> OLD.obra_id
     OR NEW.orcamento_id <> OLD.orcamento_id OR NEW.numero <> OLD.numero THEN
    RAISE EXCEPTION 'solicitacao: empresa, obra, orcamento de referencia e numero nao podem ser alterados';
  END IF;
  IF OLD.status <> 'ABERTA' THEN
    RAISE EXCEPTION 'solicitacao: encerrada e imutavel';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER solicitacao_protege BEFORE UPDATE ON "solicitacao_compra"
  FOR EACH ROW EXECUTE FUNCTION solicitacao_protege();
--> statement-breakpoint

-- Itens da solicitação, cotações e itens de cotação só mudam enquanto a solicitação está
-- aberta. A leitura usa FOR SHARE: uma alteração em paralelo a uma seleção ou a um
-- cancelamento espera o desfecho e decide pelo estado final (mesmo desenho do orçamento).
CREATE FUNCTION compras_exige_solicitacao_aberta() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status status_solicitacao;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT status INTO v_status FROM solicitacao_compra WHERE id = OLD.solicitacao_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'ABERTA' THEN
      RAISE EXCEPTION 'solicitacao: encerrada e imutavel';
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT status INTO v_status FROM solicitacao_compra WHERE id = NEW.solicitacao_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'ABERTA' THEN
      RAISE EXCEPTION 'solicitacao: encerrada e imutavel';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
--> statement-breakpoint
CREATE TRIGGER solicitacao_item_exige_aberta BEFORE INSERT OR UPDATE OR DELETE ON "solicitacao_item"
  FOR EACH ROW EXECUTE FUNCTION compras_exige_solicitacao_aberta();
--> statement-breakpoint
CREATE TRIGGER cotacao_exige_aberta BEFORE INSERT OR UPDATE OR DELETE ON "cotacao"
  FOR EACH ROW EXECUTE FUNCTION compras_exige_solicitacao_aberta();
--> statement-breakpoint
CREATE TRIGGER cotacao_item_exige_aberta BEFORE INSERT OR UPDATE OR DELETE ON "cotacao_item"
  FOR EACH ROW EXECUTE FUNCTION compras_exige_solicitacao_aberta();
--> statement-breakpoint

-- Uma cotação que já saiu de ABERTA (selecionada ou não selecionada) não muda mais,
-- e a solicitação e o fornecedor de uma cotação nunca mudam.
CREATE FUNCTION cotacao_protege() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.empresa_id <> OLD.empresa_id OR NEW.solicitacao_id <> OLD.solicitacao_id
     OR NEW.fornecedor_id <> OLD.fornecedor_id THEN
    RAISE EXCEPTION 'cotacao: empresa, solicitacao e fornecedor nao podem ser alterados';
  END IF;
  IF OLD.status <> 'ABERTA' THEN
    RAISE EXCEPTION 'cotacao: encerrada e imutavel';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER cotacao_protege BEFORE UPDATE ON "cotacao"
  FOR EACH ROW EXECUTE FUNCTION cotacao_protege();
--> statement-breakpoint

-- RLS: leitura para membros da empresa do contexto; escrita somente para ADMIN.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['parceiro', 'solicitacao_compra', 'solicitacao_item', 'cotacao', 'cotacao_item', 'solicitacao_evento']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO gestao_app USING (empresa_id = app_empresa_id() AND eh_membro(empresa_id))', t || '_leitura', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO gestao_app WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id))', t || '_inclusao', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO gestao_app USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id)) WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id))', t || '_alteracao', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO gestao_app USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id))', t || '_exclusao', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- Sem DELETE em fornecedores, solicitações e cotações: nada do processo é apagado.
-- O histórico só aceita inclusão.
GRANT SELECT, INSERT, UPDATE ON "parceiro", "solicitacao_compra", "cotacao" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "solicitacao_item", "cotacao_item" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "solicitacao_evento" TO gestao_app;
