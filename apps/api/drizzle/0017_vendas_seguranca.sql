-- Unidades, reservas e vendas: restrições, disponibilidade, imutabilidade, origem da
-- cobrança, RLS e privilégios.
--
-- Ordem das travas, sempre a mesma:
--   chave de idempotência -> unidade -> venda/reserva -> documento financeiro -> conta.
-- Reservar, confirmar e cancelar venda travam a linha da unidade. Os gatilhos fazem o mesmo
-- para quem escrever direto no banco. O cancelamento de documento e a baixa travam só o
-- documento (e a conta) e apenas LEEM a venda, sem trava: não há inversão possível.
--
-- A disponibilidade da unidade não é gravada. "Vendida" é ter uma venda confirmada;
-- "reservada" é ter uma reserva não cancelada, não convertida e com a validade no futuro
-- pelo relógio do servidor (clock_timestamp), conferida depois de obter a trava.

ALTER TABLE "unidade" ADD CONSTRAINT "unidade_valores" CHECK (
  char_length("identificacao") BETWEEN 1 AND 40
  AND ("bloco" IS NULL OR char_length("bloco") BETWEEN 1 AND 40)
  AND ("area_m2" IS NULL OR "area_m2" > 0)
  AND "preco_tabela_centavos" > 0
);
--> statement-breakpoint
ALTER TABLE "reserva" ADD CONSTRAINT "reserva_situacao_coerente" CHECK (
  (("cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
    OR ("cancelado_em" IS NOT NULL AND "cancelado_por" IS NOT NULL AND char_length(coalesce("motivo_cancelamento", '')) >= 5))
  AND (("convertida_em" IS NULL) = ("venda_id" IS NULL))
  AND NOT ("cancelado_em" IS NOT NULL AND "convertida_em" IS NOT NULL)
  AND "valida_ate" > "criado_em"
);
--> statement-breakpoint
ALTER TABLE "venda" ADD CONSTRAINT "venda_situacao_coerente" CHECK (
  "numero" >= 1 AND "valor_negociado_centavos" > 0
  AND (("status" = 'RASCUNHO' AND "confirmado_em" IS NULL AND "confirmado_por" IS NULL AND "preco_tabela_centavos" IS NULL
        AND "cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
    OR ("status" = 'CONFIRMADA' AND "confirmado_em" IS NOT NULL AND "confirmado_por" IS NOT NULL AND "preco_tabela_centavos" IS NOT NULL
        AND "cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
    OR ("status" = 'CANCELADA' AND "cancelado_em" IS NOT NULL AND "cancelado_por" IS NOT NULL
        AND char_length(coalesce("motivo_cancelamento", '')) >= 5
        AND (("confirmado_em" IS NULL) = ("preco_tabela_centavos" IS NULL))))
);
--> statement-breakpoint
ALTER TABLE "venda_parcela" ADD CONSTRAINT "venda_parcela_valores" CHECK ("numero" >= 1 AND "valor_centavos" > 0);
--> statement-breakpoint

-- Documento a receber com origem em venda: mesma empresa, obra e comprador da venda, e no
-- máximo um documento ativo por venda.
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_venda_fk"
  FOREIGN KEY ("empresa_id", "venda_id", "obra_id", "parceiro_id")
  REFERENCES "venda" ("empresa_id", "id", "obra_id", "cliente_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "documento_um_ativo_por_venda" ON "documento_financeiro" ("venda_id")
  WHERE "venda_id" IS NOT NULL AND "cancelado_em" IS NULL;
--> statement-breakpoint
ALTER TABLE "documento_financeiro" DROP CONSTRAINT "documento_origem_coerente";
--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_origem_coerente" CHECK (
  ("pedido_id" IS NULL OR ("natureza" = 'PAGAR' AND "obra_id" IS NOT NULL))
  AND ("medicao_id" IS NULL OR ("natureza" = 'RECEBER' AND "obra_id" IS NOT NULL AND "pedido_id" IS NULL))
  AND ("venda_id" IS NULL OR ("natureza" = 'RECEBER' AND "obra_id" IS NOT NULL AND "pedido_id" IS NULL AND "medicao_id" IS NULL))
);
--> statement-breakpoint

-- Unidade: só em empreendimento; não troca de obra; não é inativada enquanto reservada ou vendida.
CREATE FUNCTION unidade_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tipo tipo_obra;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT tipo INTO v_tipo FROM obra WHERE id = NEW.obra_id;
    IF v_tipo IS DISTINCT FROM 'EMPREENDIMENTO' THEN
      RAISE EXCEPTION 'unidade: exige obra do tipo empreendimento';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.empresa_id <> OLD.empresa_id OR NEW.obra_id <> OLD.obra_id THEN
    RAISE EXCEPTION 'unidade: empresa e obra nao podem ser alteradas';
  END IF;
  IF OLD.ativo AND NOT NEW.ativo THEN
    IF EXISTS (SELECT 1 FROM venda v WHERE v.unidade_id = NEW.id AND v.status = 'CONFIRMADA')
       OR EXISTS (SELECT 1 FROM reserva r WHERE r.unidade_id = NEW.id AND r.cancelado_em IS NULL
                  AND r.convertida_em IS NULL AND r.valida_ate > clock_timestamp()) THEN
      RAISE EXCEPTION 'unidade: reservada ou vendida nao pode ser inativada';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER unidade_protege BEFORE INSERT OR UPDATE ON "unidade"
  FOR EACH ROW EXECUTE FUNCTION unidade_protege();
--> statement-breakpoint

-- Reserva: sob a trava da unidade, no máximo uma válida, nunca em unidade vendida. Depois de
-- criada só aceita o cancelamento ou a conversão em venda; cancelada ou convertida, não muda.
CREATE FUNCTION reserva_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ativo boolean;
  v_cliente boolean;
  v_cliente_ativo boolean;
  v_venda record;
  livres text[] := ARRAY['versao', 'atualizado_em', 'cancelado_por', 'cancelado_em', 'motivo_cancelamento', 'venda_id', 'convertida_em'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT ativo INTO v_ativo FROM unidade WHERE id = NEW.unidade_id FOR UPDATE;
    IF v_ativo IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'reserva: exige unidade ativa';
    END IF;
    SELECT eh_cliente, ativo INTO v_cliente, v_cliente_ativo FROM parceiro WHERE id = NEW.cliente_id;
    IF v_cliente IS DISTINCT FROM true OR v_cliente_ativo IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'reserva: exige parceiro ativo com papel de cliente';
    END IF;
    IF NEW.cancelado_em IS NOT NULL OR NEW.convertida_em IS NOT NULL THEN
      RAISE EXCEPTION 'reserva: nasce valida';
    END IF;
    -- A validade é conferida pelo relógio do servidor, depois de obtida a trava da unidade.
    IF NEW.valida_ate <= clock_timestamp() THEN
      RAISE EXCEPTION 'reserva: validade ja vencida';
    END IF;
    IF EXISTS (SELECT 1 FROM venda v WHERE v.unidade_id = NEW.unidade_id AND v.status = 'CONFIRMADA') THEN
      RAISE EXCEPTION 'reserva: unidade vendida nao pode ser reservada';
    END IF;
    IF EXISTS (SELECT 1 FROM reserva r WHERE r.unidade_id = NEW.unidade_id AND r.cancelado_em IS NULL
               AND r.convertida_em IS NULL AND r.valida_ate > clock_timestamp()) THEN
      RAISE EXCEPTION 'reserva: unidade ja possui reserva valida';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.cancelado_em IS NOT NULL OR OLD.convertida_em IS NOT NULL THEN
    RAISE EXCEPTION 'reserva: cancelada ou convertida e imutavel';
  END IF;
  IF (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
    RAISE EXCEPTION 'reserva: registrada e imutavel; cancele e crie outra';
  END IF;
  IF NEW.venda_id IS NOT NULL THEN
    SELECT status, cliente_id INTO v_venda FROM venda WHERE id = NEW.venda_id;
    IF v_venda.status IS DISTINCT FROM 'CONFIRMADA' OR v_venda.cliente_id IS DISTINCT FROM NEW.cliente_id THEN
      RAISE EXCEPTION 'reserva: so e convertida em venda confirmada do mesmo comprador';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER reserva_protege BEFORE INSERT OR UPDATE ON "reserva"
  FOR EACH ROW EXECUTE FUNCTION reserva_protege();
--> statement-breakpoint

-- Venda: nasce em rascunho. A confirmação trava a unidade, confere disponibilidade, reserva,
-- comprador e condições comerciais e copia o preço de tabela. Confirmada, só aceita o
-- cancelamento, e apenas sem recebimento válido. Cancelada, não muda mais.
CREATE FUNCTION venda_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_unidade record;
  v_cliente record;
  v_soma numeric;
  v_parcelas integer;
  livres text[] := ARRAY['status', 'versao', 'atualizado_em', 'atualizado_por', 'cancelado_por', 'cancelado_em', 'motivo_cancelamento'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'RASCUNHO' THEN
      RAISE EXCEPTION 'venda: nasce em rascunho';
    END IF;
    SELECT eh_cliente INTO v_cliente FROM parceiro WHERE id = NEW.cliente_id;
    IF v_cliente.eh_cliente IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'venda: exige parceiro com papel de cliente';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.empresa_id <> OLD.empresa_id OR NEW.obra_id <> OLD.obra_id OR NEW.unidade_id <> OLD.unidade_id OR NEW.numero <> OLD.numero THEN
    RAISE EXCEPTION 'venda: empresa, obra, unidade e numero nao podem ser alterados';
  END IF;
  IF OLD.status = 'CANCELADA' THEN
    RAISE EXCEPTION 'venda: cancelada e imutavel';
  END IF;

  IF OLD.status = 'CONFIRMADA' THEN
    IF NEW.status = 'RASCUNHO' OR (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
      RAISE EXCEPTION 'venda: confirmada e imutavel';
    END IF;
    IF NEW.status = 'CANCELADA' THEN
      PERFORM 1 FROM unidade WHERE id = NEW.unidade_id FOR UPDATE;
      IF EXISTS (SELECT 1 FROM baixa b JOIN documento_financeiro d ON d.id = b.documento_id
                 WHERE d.venda_id = NEW.id AND b.estornado_em IS NULL) THEN
        RAISE EXCEPTION 'venda: possui recebimento valido e nao pode ser cancelada';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- Estava em rascunho.
  IF NEW.status = 'CONFIRMADA' THEN
    SELECT ativo, preco_tabela_centavos INTO v_unidade FROM unidade WHERE id = NEW.unidade_id FOR UPDATE;
    IF v_unidade.ativo IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'venda: exige unidade ativa';
    END IF;
    SELECT eh_cliente, ativo INTO v_cliente FROM parceiro WHERE id = NEW.cliente_id;
    IF v_cliente.eh_cliente IS DISTINCT FROM true OR v_cliente.ativo IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'venda: exige comprador ativo com papel de cliente';
    END IF;
    IF EXISTS (SELECT 1 FROM venda v WHERE v.unidade_id = NEW.unidade_id AND v.status = 'CONFIRMADA' AND v.id <> NEW.id) THEN
      RAISE EXCEPTION 'venda: unidade ja possui venda confirmada';
    END IF;
    -- Reserva válida de outro comprador impede a venda; expirada ou cancelada, não.
    IF EXISTS (SELECT 1 FROM reserva r WHERE r.unidade_id = NEW.unidade_id AND r.cancelado_em IS NULL
               AND r.convertida_em IS NULL AND r.valida_ate > clock_timestamp() AND r.cliente_id <> NEW.cliente_id) THEN
      RAISE EXCEPTION 'venda: unidade reservada para outro comprador';
    END IF;
    SELECT coalesce(sum(valor_centavos), 0), count(*) INTO v_soma, v_parcelas FROM venda_parcela WHERE venda_id = NEW.id;
    IF v_parcelas = 0 OR v_soma <> NEW.valor_negociado_centavos THEN
      RAISE EXCEPTION 'venda: entrada e parcelas devem somar exatamente o valor negociado';
    END IF;
    -- O preço de tabela preservado é o da unidade neste momento; quem chama não escolhe.
    NEW.preco_tabela_centavos := v_unidade.preco_tabela_centavos;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER venda_protege BEFORE INSERT OR UPDATE ON "venda"
  FOR EACH ROW EXECUTE FUNCTION venda_protege();
--> statement-breakpoint

-- Conferido ao confirmar a transação: venda confirmada tem exatamente a sua cobrança ativa,
-- no valor negociado; venda cancelada não mantém cobrança ativa.
CREATE FUNCTION venda_confere_cobranca() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_venda record;
  v_ativo boolean;
BEGIN
  SELECT status, valor_negociado_centavos INTO v_venda FROM venda WHERE id = NEW.id;
  v_ativo := EXISTS (SELECT 1 FROM documento_financeiro d WHERE d.venda_id = NEW.id AND d.cancelado_em IS NULL
                     AND d.valor_principal_centavos = v_venda.valor_negociado_centavos);
  IF v_venda.status = 'CONFIRMADA' AND NOT v_ativo THEN
    RAISE EXCEPTION 'venda: confirmada exige documento a receber ativo no valor negociado';
  END IF;
  IF v_venda.status = 'CANCELADA'
     AND EXISTS (SELECT 1 FROM documento_financeiro d WHERE d.venda_id = NEW.id AND d.cancelado_em IS NULL) THEN
    RAISE EXCEPTION 'venda: cancelada nao pode manter documento ativo';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER venda_confere_cobranca AFTER UPDATE ON "venda"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION venda_confere_cobranca();
--> statement-breakpoint

-- Condições comerciais só mudam com a venda em rascunho.
CREATE FUNCTION venda_parcela_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status status_venda;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT status INTO v_status FROM venda WHERE id = OLD.venda_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'venda: confirmada ou cancelada e imutavel';
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT status INTO v_status FROM venda WHERE id = NEW.venda_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'venda: confirmada ou cancelada e imutavel';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
--> statement-breakpoint
CREATE TRIGGER venda_parcela_protege BEFORE INSERT OR UPDATE OR DELETE ON "venda_parcela"
  FOR EACH ROW EXECUTE FUNCTION venda_parcela_protege();
--> statement-breakpoint

-- Documento financeiro: mantém as regras anteriores e passa a conferir a origem em venda.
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
  v_venda record;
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

  IF NEW.venda_id IS NOT NULL THEN
    -- A cobrança da venda nasce na mesma transação da confirmação, no valor negociado.
    SELECT status, valor_negociado_centavos INTO v_venda FROM venda WHERE id = NEW.venda_id;
    IF v_venda.status IS DISTINCT FROM 'CONFIRMADA' THEN
      RAISE EXCEPTION 'documento: exige venda confirmada';
    END IF;
    IF NEW.valor_principal_centavos <> v_venda.valor_negociado_centavos THEN
      RAISE EXCEPTION 'documento: valor difere do valor negociado da venda';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- Cancelar sozinho o documento de uma venda confirmada deixaria a venda sem cobrança: o
-- caminho é cancelar a venda, que cancela o documento junto. A venda é só lida, sem trava.
CREATE OR REPLACE FUNCTION documento_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  livres text[] := ARRAY['versao', 'atualizado_em', 'cancelado_por', 'cancelado_em', 'motivo_cancelamento'];
BEGIN
  IF OLD.cancelado_em IS NOT NULL THEN
    RAISE EXCEPTION 'documento: cancelado e imutavel';
  END IF;
  IF (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
    RAISE EXCEPTION 'documento: confirmado e imutavel; corrija por cancelamento e novo lancamento';
  END IF;
  IF NEW.cancelado_em IS NOT NULL
     AND EXISTS (SELECT 1 FROM baixa b WHERE b.documento_id = NEW.id AND b.estornado_em IS NULL) THEN
    RAISE EXCEPTION 'documento: possui baixa valida e nao pode ser cancelado';
  END IF;
  IF NEW.cancelado_em IS NOT NULL AND NEW.venda_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM venda v WHERE v.id = NEW.venda_id AND v.status = 'CONFIRMADA') THEN
    RAISE EXCEPTION 'documento: pertence a venda confirmada; cancele a venda';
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
  FOREACH t IN ARRAY ARRAY['unidade', 'reserva', 'venda', 'venda_parcela', 'unidade_evento']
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

-- Privilégios mínimos. Unidades, reservas e vendas não são apagadas; só as parcelas de um
-- rascunho de venda podem ser trocadas. O histórico só aceita inclusão.
GRANT SELECT, INSERT, UPDATE ON "unidade", "reserva", "venda" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "venda_parcela" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "unidade_evento" TO gestao_app;
