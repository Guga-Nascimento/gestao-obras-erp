-- Contratos, aditivos e medições: restrições, imutabilidade, limites de quantidade,
-- origem da cobrança, RLS e privilégios.
--
-- Ordem das travas, sempre a mesma:
--   chave de idempotência -> contrato -> medição/aditivo -> documento financeiro -> conta.
-- Aprovar aditivo, aprovar ou estornar medição, gerar cobrança, cancelar e encerrar travam a
-- linha do contrato. Os gatilhos fazem o mesmo para quem escrever direto no banco.

ALTER TABLE "contrato" ADD CONSTRAINT "contrato_textos" CHECK (char_length("numero") BETWEEN 1 AND 40 AND char_length("objeto") BETWEEN 1 AND 500);
--> statement-breakpoint
ALTER TABLE "contrato" ADD CONSTRAINT "contrato_datas_coerentes" CHECK ("data_inicio" IS NULL OR "data_termino" IS NULL OR "data_termino" >= "data_inicio");
--> statement-breakpoint
-- Cada situação registra o seu responsável, a sua data e, no cancelamento, o motivo.
ALTER TABLE "contrato" ADD CONSTRAINT "contrato_situacao_coerente" CHECK (
  ("status" = 'RASCUNHO' AND "aprovado_em" IS NULL AND "cancelado_em" IS NULL AND "encerrado_em" IS NULL)
  OR ("status" = 'ATIVO' AND "aprovado_em" IS NOT NULL AND "aprovado_por" IS NOT NULL AND "cancelado_em" IS NULL AND "encerrado_em" IS NULL)
  OR ("status" = 'ENCERRADO' AND "aprovado_em" IS NOT NULL AND "encerrado_em" IS NOT NULL AND "encerrado_por" IS NOT NULL AND "cancelado_em" IS NULL)
  OR ("status" = 'CANCELADO' AND "cancelado_em" IS NOT NULL AND "cancelado_por" IS NOT NULL
      AND char_length(coalesce("motivo_cancelamento", '')) >= 5 AND "encerrado_em" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "contrato_item" ADD CONSTRAINT "contrato_item_valores" CHECK (
  "ordem" >= 1 AND "quantidade" > 0 AND "preco_unitario_centavos" >= 0
  AND char_length("descricao") BETWEEN 1 AND 200 AND char_length("unidade") BETWEEN 1 AND 20
);
--> statement-breakpoint
ALTER TABLE "aditivo" ADD CONSTRAINT "aditivo_situacao_coerente" CHECK (
  "numero" >= 1 AND char_length("motivo") >= 5
  AND (("status" = 'RASCUNHO' AND "aprovado_em" IS NULL AND "aprovado_por" IS NULL)
    OR ("status" = 'APROVADO' AND "aprovado_em" IS NOT NULL AND "aprovado_por" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "aditivo_alteracao" ADD CONSTRAINT "aditivo_alteracao_nao_nula" CHECK ("delta_quantidade" <> 0);
--> statement-breakpoint
ALTER TABLE "medicao" ADD CONSTRAINT "medicao_situacao_coerente" CHECK (
  "numero" >= 1 AND "periodo_fim" >= "periodo_inicio"
  AND (("status" = 'RASCUNHO' AND "aprovado_em" IS NULL AND "valor_centavos" IS NULL AND "estornado_em" IS NULL)
    OR ("status" = 'APROVADA' AND "aprovado_em" IS NOT NULL AND "aprovado_por" IS NOT NULL AND "valor_centavos" IS NOT NULL
        AND "valor_centavos" >= 0 AND "estornado_em" IS NULL)
    OR ("status" = 'ESTORNADA' AND "aprovado_em" IS NOT NULL AND "valor_centavos" IS NOT NULL AND "estornado_em" IS NOT NULL
        AND "estornado_por" IS NOT NULL AND char_length(coalesce("motivo_estorno", '')) >= 5))
);
--> statement-breakpoint
ALTER TABLE "medicao_item" ADD CONSTRAINT "medicao_item_valores" CHECK ("quantidade" > 0 AND ("valor_centavos" IS NULL OR "valor_centavos" >= 0));
--> statement-breakpoint

-- Documento a receber com origem em medição: mesma empresa, obra e cliente da medição,
-- e no máximo um documento ativo por medição.
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_medicao_fk"
  FOREIGN KEY ("empresa_id", "medicao_id", "obra_id", "parceiro_id")
  REFERENCES "medicao" ("empresa_id", "id", "obra_id", "cliente_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "documento_um_ativo_por_medicao" ON "documento_financeiro" ("medicao_id")
  WHERE "medicao_id" IS NOT NULL AND "cancelado_em" IS NULL;
--> statement-breakpoint
ALTER TABLE "documento_financeiro" DROP CONSTRAINT "documento_origem_coerente";
--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_origem_coerente" CHECK (
  ("pedido_id" IS NULL OR ("natureza" = 'PAGAR' AND "obra_id" IS NOT NULL))
  AND ("medicao_id" IS NULL OR ("natureza" = 'RECEBER' AND "obra_id" IS NOT NULL AND "pedido_id" IS NULL))
);
--> statement-breakpoint

-- Quantidade vigente do item: base (se o item é da base ou de aditivo já aprovado) mais as
-- alterações de aditivos aprovados. A base nunca é reescrita.
CREATE FUNCTION contrato_item_qtd_vigente(p_item uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN ci.aditivo_id IS NULL OR a0.status = 'APROVADO' THEN ci.quantidade ELSE 0 END
       + coalesce((SELECT sum(al.delta_quantidade) FROM aditivo_alteracao al
                   JOIN aditivo a ON a.id = al.aditivo_id
                   WHERE al.contrato_item_id = ci.id AND a.status = 'APROVADO'), 0)
  FROM contrato_item ci LEFT JOIN aditivo a0 ON a0.id = ci.aditivo_id
  WHERE ci.id = p_item
$$;
--> statement-breakpoint
-- Quantidade medida válida do item: medições aprovadas e não estornadas.
CREATE FUNCTION contrato_item_qtd_medida(p_item uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(sum(mi.quantidade), 0)
  FROM medicao_item mi JOIN medicao m ON m.id = mi.medicao_id
  WHERE mi.contrato_item_id = p_item AND m.status = 'APROVADA'
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION contrato_item_qtd_vigente(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION contrato_item_qtd_medida(uuid) FROM PUBLIC;
--> statement-breakpoint

-- Contrato só para obra executada para cliente e parceiro com papel de cliente.
CREATE FUNCTION contrato_confere_inclusao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tipo tipo_obra;
  v_cliente boolean;
BEGIN
  SELECT tipo INTO v_tipo FROM obra WHERE id = NEW.obra_id;
  IF v_tipo IS DISTINCT FROM 'EXECUCAO_CLIENTE' THEN
    RAISE EXCEPTION 'contrato: exige obra executada para cliente';
  END IF;
  SELECT eh_cliente INTO v_cliente FROM parceiro WHERE id = NEW.cliente_id;
  IF v_cliente IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'contrato: exige parceiro com papel de cliente';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER contrato_confere_inclusao BEFORE INSERT ON "contrato"
  FOR EACH ROW EXECUTE FUNCTION contrato_confere_inclusao();
--> statement-breakpoint

-- Ciclo de vida do contrato. A aprovação congela a base; cancelamento e encerramento têm
-- condições próprias; depois deles, o contrato não muda mais.
CREATE FUNCTION contrato_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  livres text[] := ARRAY['versao', 'atualizado_em', 'atualizado_por', 'status', 'cancelado_por', 'cancelado_em',
                         'motivo_cancelamento', 'encerrado_por', 'encerrado_em'];
BEGIN
  IF NEW.empresa_id <> OLD.empresa_id OR NEW.obra_id <> OLD.obra_id THEN
    RAISE EXCEPTION 'contrato: empresa e obra nao podem ser alteradas';
  END IF;
  IF OLD.status IN ('ENCERRADO', 'CANCELADO') THEN
    RAISE EXCEPTION 'contrato: encerrado ou cancelado e imutavel';
  END IF;

  IF OLD.status = 'RASCUNHO' THEN
    IF NEW.status NOT IN ('RASCUNHO', 'ATIVO', 'CANCELADO') THEN
      RAISE EXCEPTION 'contrato: transicao de situacao invalida';
    END IF;
    IF NEW.status = 'ATIVO' AND NOT EXISTS (SELECT 1 FROM contrato_item ci WHERE ci.contrato_id = NEW.id) THEN
      RAISE EXCEPTION 'contrato: aprovacao exige pelo menos um item';
    END IF;
    RETURN NEW;
  END IF;

  -- A partir daqui o contrato estava ATIVO: a base aprovada não muda.
  IF (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
    RAISE EXCEPTION 'contrato: base aprovada e imutavel; altere por aditivo';
  END IF;
  IF NEW.status = 'RASCUNHO' THEN
    RAISE EXCEPTION 'contrato: transicao de situacao invalida';
  END IF;
  IF NEW.status = 'CANCELADO' THEN
    IF EXISTS (SELECT 1 FROM medicao m WHERE m.contrato_id = NEW.id AND m.status = 'APROVADA') THEN
      RAISE EXCEPTION 'contrato: possui medicao aprovada e nao pode ser cancelado';
    END IF;
    IF EXISTS (SELECT 1 FROM documento_financeiro d JOIN medicao m ON m.id = d.medicao_id
               WHERE m.contrato_id = NEW.id AND d.cancelado_em IS NULL) THEN
      RAISE EXCEPTION 'contrato: possui documento financeiro ativo e nao pode ser cancelado';
    END IF;
  END IF;
  IF NEW.status = 'ENCERRADO' THEN
    IF EXISTS (SELECT 1 FROM medicao m WHERE m.contrato_id = NEW.id AND m.status = 'RASCUNHO')
       OR EXISTS (SELECT 1 FROM aditivo a WHERE a.contrato_id = NEW.id AND a.status = 'RASCUNHO') THEN
      RAISE EXCEPTION 'contrato: possui medicao ou aditivo em rascunho e nao pode ser encerrado';
    END IF;
    IF EXISTS (SELECT 1 FROM contrato_item ci WHERE ci.contrato_id = NEW.id
               AND contrato_item_qtd_vigente(ci.id) <> contrato_item_qtd_medida(ci.id)) THEN
      RAISE EXCEPTION 'contrato: execucao incompleta e nao pode ser encerrado';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER contrato_protege BEFORE UPDATE ON "contrato"
  FOR EACH ROW EXECUTE FUNCTION contrato_protege();
--> statement-breakpoint

-- Itens: os da base só mudam com o contrato em rascunho; os de aditivo, com o aditivo em
-- rascunho. A leitura usa FOR SHARE para esperar uma aprovação em andamento.
CREATE FUNCTION contrato_item_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_linha record;
  v_contrato status_contrato;
  v_aditivo status_aditivo;
BEGIN
  IF TG_OP = 'DELETE' THEN v_linha := OLD; ELSE v_linha := NEW; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.contrato_id <> OLD.contrato_id OR NEW.aditivo_id IS DISTINCT FROM OLD.aditivo_id) THEN
    RAISE EXCEPTION 'contrato: vinculos do item nao podem ser alterados';
  END IF;

  SELECT status INTO v_contrato FROM contrato WHERE id = v_linha.contrato_id FOR SHARE;
  IF v_linha.aditivo_id IS NULL THEN
    IF v_contrato IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'contrato: base aprovada e imutavel; altere por aditivo';
    END IF;
  ELSE
    SELECT status INTO v_aditivo FROM aditivo WHERE id = v_linha.aditivo_id FOR SHARE;
    IF v_contrato IS DISTINCT FROM 'ATIVO' OR v_aditivo IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'aditivo: aprovado e imutavel';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER contrato_item_protege BEFORE INSERT OR UPDATE OR DELETE ON "contrato_item"
  FOR EACH ROW EXECUTE FUNCTION contrato_item_protege();
--> statement-breakpoint

-- Aditivo: só em contrato ativo; aprovado é imutável; a aprovação recusa redução abaixo do
-- que já foi medido.
CREATE FUNCTION aditivo_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_contrato status_contrato;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT status INTO v_contrato FROM contrato WHERE id = NEW.contrato_id FOR SHARE;
    IF v_contrato IS DISTINCT FROM 'ATIVO' THEN
      RAISE EXCEPTION 'aditivo: exige contrato ativo';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'APROVADO' THEN
    RAISE EXCEPTION 'aditivo: aprovado e imutavel';
  END IF;
  IF NEW.contrato_id <> OLD.contrato_id OR NEW.numero <> OLD.numero THEN
    RAISE EXCEPTION 'aditivo: contrato e numero nao podem ser alterados';
  END IF;

  IF NEW.status = 'APROVADO' THEN
    SELECT status INTO v_contrato FROM contrato WHERE id = NEW.contrato_id FOR UPDATE;
    IF v_contrato IS DISTINCT FROM 'ATIVO' THEN
      RAISE EXCEPTION 'aditivo: exige contrato ativo';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM aditivo_alteracao al WHERE al.aditivo_id = NEW.id)
       AND NOT EXISTS (SELECT 1 FROM contrato_item ci WHERE ci.aditivo_id = NEW.id) THEN
      RAISE EXCEPTION 'aditivo: aprovacao exige pelo menos uma alteracao';
    END IF;
    -- Neste ponto o aditivo ainda é rascunho, então a quantidade vigente não o inclui.
    IF EXISTS (
      SELECT 1 FROM aditivo_alteracao al
      WHERE al.aditivo_id = NEW.id
        AND contrato_item_qtd_vigente(al.contrato_item_id) + al.delta_quantidade < contrato_item_qtd_medida(al.contrato_item_id)
    ) THEN
      RAISE EXCEPTION 'aditivo: reducao abaixo da quantidade ja medida';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER aditivo_protege BEFORE INSERT OR UPDATE ON "aditivo"
  FOR EACH ROW EXECUTE FUNCTION aditivo_protege();
--> statement-breakpoint

CREATE FUNCTION aditivo_alteracao_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status status_aditivo;
  v_origem uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT status INTO v_status FROM aditivo WHERE id = OLD.aditivo_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'aditivo: aprovado e imutavel';
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT status INTO v_status FROM aditivo WHERE id = NEW.aditivo_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'aditivo: aprovado e imutavel';
    END IF;
    -- A alteração só vale para item já vigente; item novo entra com a sua própria quantidade.
    SELECT aditivo_id INTO v_origem FROM contrato_item WHERE id = NEW.contrato_item_id;
    IF v_origem = NEW.aditivo_id THEN
      RAISE EXCEPTION 'aditivo: item novo nao recebe alteracao no mesmo aditivo';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
--> statement-breakpoint
CREATE TRIGGER aditivo_alteracao_protege BEFORE INSERT OR UPDATE OR DELETE ON "aditivo_alteracao"
  FOR EACH ROW EXECUTE FUNCTION aditivo_alteracao_protege();
--> statement-breakpoint

-- Medição: só em contrato ativo; a aprovação trava o contrato e confere o saldo de cada
-- item; aprovada, só aceita o estorno integral; estornada, não muda mais.
CREATE FUNCTION medicao_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_contrato status_contrato;
  livres text[] := ARRAY['status', 'versao', 'atualizado_em', 'atualizado_por', 'estornado_por', 'estornado_em', 'motivo_estorno'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT status INTO v_contrato FROM contrato WHERE id = NEW.contrato_id FOR SHARE;
    IF v_contrato IS DISTINCT FROM 'ATIVO' THEN
      RAISE EXCEPTION 'medicao: exige contrato ativo';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.contrato_id <> OLD.contrato_id OR NEW.numero <> OLD.numero THEN
    RAISE EXCEPTION 'medicao: contrato e numero nao podem ser alterados';
  END IF;
  IF OLD.status = 'ESTORNADA' THEN
    RAISE EXCEPTION 'medicao: estornada e imutavel';
  END IF;

  IF OLD.status = 'APROVADA' THEN
    IF NEW.status = 'RASCUNHO' OR (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
      RAISE EXCEPTION 'medicao: aprovada e imutavel; corrija por estorno';
    END IF;
    IF NEW.status = 'ESTORNADA'
       AND EXISTS (SELECT 1 FROM documento_financeiro d WHERE d.medicao_id = NEW.id AND d.cancelado_em IS NULL) THEN
      RAISE EXCEPTION 'medicao: possui documento financeiro ativo e nao pode ser estornada';
    END IF;
    RETURN NEW;
  END IF;

  -- Estava em rascunho.
  IF NEW.status = 'ESTORNADA' THEN
    RAISE EXCEPTION 'medicao: so medicao aprovada pode ser estornada';
  END IF;
  IF NEW.status = 'APROVADA' THEN
    SELECT status INTO v_contrato FROM contrato WHERE id = NEW.contrato_id FOR UPDATE;
    IF v_contrato IS DISTINCT FROM 'ATIVO' THEN
      RAISE EXCEPTION 'medicao: exige contrato ativo';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM medicao_item mi WHERE mi.medicao_id = NEW.id) THEN
      RAISE EXCEPTION 'medicao: aprovacao exige pelo menos um item';
    END IF;
    -- A medição ainda é rascunho aqui, então a quantidade medida não a inclui.
    IF EXISTS (
      SELECT 1 FROM medicao_item mi
      WHERE mi.medicao_id = NEW.id
        AND contrato_item_qtd_medida(mi.contrato_item_id) + mi.quantidade > contrato_item_qtd_vigente(mi.contrato_item_id)
    ) THEN
      RAISE EXCEPTION 'medicao: quantidade acima do saldo contratado';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER medicao_protege BEFORE INSERT OR UPDATE ON "medicao"
  FOR EACH ROW EXECUTE FUNCTION medicao_protege();
--> statement-breakpoint

CREATE FUNCTION medicao_item_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status status_medicao;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT status INTO v_status FROM medicao WHERE id = OLD.medicao_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'medicao: aprovada e imutavel; corrija por estorno';
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT status INTO v_status FROM medicao WHERE id = NEW.medicao_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'medicao: aprovada e imutavel; corrija por estorno';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
--> statement-breakpoint
CREATE TRIGGER medicao_item_protege BEFORE INSERT OR UPDATE OR DELETE ON "medicao_item"
  FOR EACH ROW EXECUTE FUNCTION medicao_item_protege();
--> statement-breakpoint

-- Documento financeiro: mantém as regras anteriores e passa a conferir a origem em medição.
CREATE OR REPLACE FUNCTION documento_confere_inclusao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fornecedor boolean;
  v_cliente boolean;
  v_cancelado timestamptz;
  v_total bigint;
  v_documentado numeric;
  v_contrato uuid;
  v_status status_medicao;
  v_valor bigint;
BEGIN
  NEW.criado_na_transacao := pg_current_xact_id();

  SELECT eh_fornecedor, eh_cliente INTO v_fornecedor, v_cliente FROM parceiro WHERE id = NEW.parceiro_id;
  IF NEW.natureza = 'PAGAR' AND v_fornecedor IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'documento: a pagar exige parceiro fornecedor';
  END IF;
  IF NEW.natureza = 'RECEBER' AND v_cliente IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'documento: a receber exige parceiro cliente';
  END IF;

  IF NEW.pedido_id IS NOT NULL THEN
    SELECT cancelado_em, total_final_centavos INTO v_cancelado, v_total
    FROM pedido_compra WHERE id = NEW.pedido_id FOR UPDATE;
    IF v_cancelado IS NOT NULL THEN
      RAISE EXCEPTION 'documento: pedido cancelado';
    END IF;
    SELECT coalesce(sum(valor_principal_centavos), 0) INTO v_documentado
    FROM documento_financeiro WHERE pedido_id = NEW.pedido_id AND cancelado_em IS NULL;
    IF v_documentado + NEW.valor_principal_centavos > v_total THEN
      RAISE EXCEPTION 'documento: valor acima do saldo a faturar do pedido';
    END IF;
  END IF;

  IF NEW.medicao_id IS NOT NULL THEN
    -- Trava o contrato antes de ler a medição: gerar cobrança e estornar não se intercalam.
    SELECT contrato_id INTO v_contrato FROM medicao WHERE id = NEW.medicao_id;
    PERFORM 1 FROM contrato WHERE id = v_contrato FOR UPDATE;
    SELECT status, valor_centavos INTO v_status, v_valor FROM medicao WHERE id = NEW.medicao_id;
    IF v_status IS DISTINCT FROM 'APROVADA' THEN
      RAISE EXCEPTION 'documento: exige medicao aprovada';
    END IF;
    -- O valor vem da medição: nem mais, nem menos.
    IF NEW.valor_principal_centavos <> v_valor THEN
      RAISE EXCEPTION 'documento: valor difere do valor da medicao';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- RLS: leitura para membros da empresa do contexto; escrita somente para ADMIN.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contrato', 'contrato_item', 'aditivo', 'aditivo_alteracao', 'medicao', 'medicao_item', 'contrato_evento']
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

-- Privilégios mínimos. Contratos, aditivos e medições não são apagados; só os itens de
-- rascunho podem ser trocados. O histórico só aceita inclusão.
GRANT SELECT, INSERT, UPDATE ON "contrato", "aditivo", "medicao" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "contrato_item", "aditivo_alteracao", "medicao_item" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "contrato_evento" TO gestao_app;
