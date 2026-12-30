-- Financeiro: restrições, imutabilidade, limites de saldo, RLS e privilégios.
--
-- Ordem das travas, sempre a mesma, de compras para o financeiro:
--   pedido_compra -> documento_financeiro -> conta_financeira.
-- Gerar cobrança de pedido trava o pedido; baixar, estornar e cancelar travam o documento.
-- Os gatilhos fazem o mesmo para quem escrever direto no banco.

-- Todo parceiro tem ao menos um papel.
ALTER TABLE "parceiro" ADD CONSTRAINT "parceiro_tem_papel" CHECK ("eh_fornecedor" OR "eh_cliente");
--> statement-breakpoint
ALTER TABLE "conta_financeira" ADD CONSTRAINT "conta_nome_tamanho" CHECK (char_length("nome") BETWEEN 2 AND 80);
--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_valores" CHECK (
  "numero" >= 1 AND "valor_principal_centavos" > 0 AND char_length("descricao") BETWEEN 1 AND 200
  AND char_length("chave_idempotencia") BETWEEN 8 AND 100
  AND extract(day FROM "competencia") = 1
);
--> statement-breakpoint
-- Cobrança de pedido é sempre a pagar e sempre tem obra.
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_origem_coerente" CHECK (
  "pedido_id" IS NULL OR ("natureza" = 'PAGAR' AND "obra_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "documento_financeiro" ADD CONSTRAINT "documento_cancelamento_coerente" CHECK (
  ("cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
  OR ("cancelado_em" IS NOT NULL AND "cancelado_por" IS NOT NULL AND char_length(coalesce("motivo_cancelamento", '')) >= 5)
);
--> statement-breakpoint
ALTER TABLE "parcela" ADD CONSTRAINT "parcela_valores" CHECK ("numero" >= 1 AND "valor_centavos" > 0);
--> statement-breakpoint
ALTER TABLE "baixa" ADD CONSTRAINT "baixa_valores" CHECK ("valor_centavos" > 0 AND char_length("chave_idempotencia") BETWEEN 8 AND 100);
--> statement-breakpoint
ALTER TABLE "baixa" ADD CONSTRAINT "baixa_estorno_coerente" CHECK (
  ("estornado_em" IS NULL AND "estornado_por" IS NULL AND "motivo_estorno" IS NULL)
  OR ("estornado_em" IS NOT NULL AND "estornado_por" IS NOT NULL AND char_length(coalesce("motivo_estorno", '')) >= 5)
);
--> statement-breakpoint

-- Data de hoje no fuso do negócio. A API usa o mesmo fuso para validar datas de baixa.
CREATE FUNCTION hoje_no_brasil() RETURNS date
LANGUAGE sql STABLE
AS $$ SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date $$;
--> statement-breakpoint

-- Parcelas só entram na transação que cria o documento (mesma técnica do recebimento).
ALTER TABLE "documento_financeiro" ADD COLUMN "criado_na_transacao" xid8;
--> statement-breakpoint
COMMENT ON COLUMN "documento_financeiro"."criado_na_transacao" IS
  'Transação que criou o documento. Parcelas só podem ser incluídas nela. Controle interno: não é lido pela API.';
--> statement-breakpoint

-- Inclusão do documento: papel do parceiro e, quando vem de pedido, limite do saldo a faturar.
CREATE FUNCTION documento_confere_inclusao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fornecedor boolean;
  v_cliente boolean;
  v_cancelado timestamptz;
  v_total bigint;
  v_documentado numeric;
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
    -- Trava o pedido: cobranças simultâneas do mesmo pedido são conferidas uma após a outra.
    SELECT cancelado_em, total_final_centavos INTO v_cancelado, v_total
    FROM pedido_compra WHERE id = NEW.pedido_id FOR UPDATE;
    IF v_cancelado IS NOT NULL THEN
      RAISE EXCEPTION 'documento: pedido cancelado';
    END IF;
    SELECT coalesce(sum(valor_principal_centavos), 0) INTO v_documentado
    FROM documento_financeiro WHERE pedido_id = NEW.pedido_id AND cancelado_em IS NULL;
    -- O limite é o total final do pedido, que já traz frete e desconto uma única vez.
    IF v_documentado + NEW.valor_principal_centavos > v_total THEN
      RAISE EXCEPTION 'documento: valor acima do saldo a faturar do pedido';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER documento_confere_inclusao BEFORE INSERT ON "documento_financeiro"
  FOR EACH ROW EXECUTE FUNCTION documento_confere_inclusao();
--> statement-breakpoint

-- Documento confirmado não muda: só aceita avanço de versão e o cancelamento (uma vez).
-- Cancelar exige não haver baixa válida.
CREATE FUNCTION documento_protege() RETURNS trigger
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
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER documento_protege BEFORE UPDATE ON "documento_financeiro"
  FOR EACH ROW EXECUTE FUNCTION documento_protege();
--> statement-breakpoint

CREATE FUNCTION parcela_so_na_criacao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_transacao xid8;
BEGIN
  SELECT criado_na_transacao INTO v_transacao FROM documento_financeiro WHERE id = NEW.documento_id;
  IF v_transacao IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'documento: confirmado e imutavel; parcelas so entram na criacao do documento';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER parcela_so_na_criacao BEFORE INSERT ON "parcela"
  FOR EACH ROW EXECUTE FUNCTION parcela_so_na_criacao();
--> statement-breakpoint

-- A soma das parcelas é exatamente o valor principal. Conferida no fim da transação de
-- criação, quando todas as parcelas já foram incluídas.
CREATE FUNCTION documento_confere_parcelas() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_documento uuid;
  v_principal bigint;
  v_soma numeric;
BEGIN
  IF TG_TABLE_NAME = 'parcela' THEN v_documento := NEW.documento_id; ELSE v_documento := NEW.id; END IF;
  SELECT valor_principal_centavos INTO v_principal FROM documento_financeiro WHERE id = v_documento;
  SELECT coalesce(sum(valor_centavos), 0) INTO v_soma FROM parcela WHERE documento_id = v_documento;
  IF v_soma <> v_principal THEN
    RAISE EXCEPTION 'documento: a soma das parcelas difere do valor principal';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER documento_confere_parcelas AFTER INSERT ON "documento_financeiro"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION documento_confere_parcelas();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER parcela_confere_soma AFTER INSERT ON "parcela"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION documento_confere_parcelas();
--> statement-breakpoint

-- Baixa: documento ativo, conta ativa, data válida e valor dentro do saldo da parcela.
-- Trava o documento antes de conferir: duas baixas simultâneas nunca passam do saldo.
CREATE FUNCTION baixa_confere_inclusao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cancelado timestamptz;
  v_ativa boolean;
  v_abertura date;
  v_valor bigint;
  v_baixado numeric;
BEGIN
  SELECT cancelado_em INTO v_cancelado FROM documento_financeiro WHERE id = NEW.documento_id FOR UPDATE;
  IF v_cancelado IS NOT NULL THEN
    RAISE EXCEPTION 'baixa: documento cancelado';
  END IF;

  -- FOR SHARE: enquanto a baixa não termina, o saldo inicial da conta não pode ser alterado.
  SELECT ativo, data_abertura INTO v_ativa, v_abertura FROM conta_financeira WHERE id = NEW.conta_id FOR SHARE;
  IF v_ativa IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'baixa: conta inativa';
  END IF;
  IF NEW.data_baixa > hoje_no_brasil() THEN
    RAISE EXCEPTION 'baixa: data futura nao e permitida';
  END IF;
  IF NEW.data_baixa < v_abertura THEN
    RAISE EXCEPTION 'baixa: data anterior a abertura da conta';
  END IF;

  SELECT valor_centavos INTO v_valor FROM parcela WHERE id = NEW.parcela_id;
  SELECT coalesce(sum(valor_centavos), 0) INTO v_baixado
  FROM baixa WHERE parcela_id = NEW.parcela_id AND estornado_em IS NULL;
  IF v_baixado + NEW.valor_centavos > v_valor THEN
    RAISE EXCEPTION 'baixa: valor acima do saldo da parcela';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER baixa_confere_inclusao BEFORE INSERT ON "baixa"
  FOR EACH ROW EXECUTE FUNCTION baixa_confere_inclusao();
--> statement-breakpoint

-- Baixa confirmada não é editada: a única alteração aceita é o estorno, uma única vez.
CREATE FUNCTION baixa_protege() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  livres text[] := ARRAY['estornado_por', 'estornado_em', 'motivo_estorno'];
BEGIN
  IF OLD.estornado_em IS NOT NULL THEN
    RAISE EXCEPTION 'baixa: ja estornada e imutavel';
  END IF;
  IF NEW.estornado_em IS NULL OR (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
    RAISE EXCEPTION 'baixa: confirmada e imutavel; corrija por estorno';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER baixa_protege BEFORE UPDATE ON "baixa"
  FOR EACH ROW EXECUTE FUNCTION baixa_protege();
--> statement-breakpoint

-- Conta movimentada (com qualquer baixa, mesmo estornada) não muda saldo inicial nem abertura.
CREATE FUNCTION conta_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.empresa_id <> OLD.empresa_id THEN
    RAISE EXCEPTION 'conta: empresa nao pode ser alterada';
  END IF;
  IF (NEW.saldo_inicial_centavos <> OLD.saldo_inicial_centavos OR NEW.data_abertura <> OLD.data_abertura)
     AND EXISTS (SELECT 1 FROM baixa b WHERE b.conta_id = OLD.id) THEN
    RAISE EXCEPTION 'conta: ja movimentada; saldo inicial e data de abertura nao podem ser alterados';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER conta_protege BEFORE UPDATE ON "conta_financeira"
  FOR EACH ROW EXECUTE FUNCTION conta_protege();
--> statement-breakpoint

-- Pedido: mantém as regras anteriores e passa a bloquear o cancelamento quando há
-- documento financeiro ativo.
CREATE OR REPLACE FUNCTION pedido_protege() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  livres text[] := ARRAY['versao', 'atualizado_em', 'cancelado_por', 'cancelado_em', 'motivo_cancelamento'];
BEGIN
  IF OLD.cancelado_em IS NOT NULL THEN
    RAISE EXCEPTION 'pedido: cancelado e imutavel';
  END IF;
  IF (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
    RAISE EXCEPTION 'pedido: vinculos e valores comerciais sao imutaveis apos a emissao';
  END IF;
  IF NEW.cancelado_em IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM recebimento r WHERE r.pedido_id = NEW.id AND r.estornado_em IS NULL) THEN
      RAISE EXCEPTION 'pedido: possui recebimento valido e nao pode ser cancelado';
    END IF;
    IF EXISTS (SELECT 1 FROM documento_financeiro d WHERE d.pedido_id = NEW.id AND d.cancelado_em IS NULL) THEN
      RAISE EXCEPTION 'pedido: possui documento financeiro ativo e nao pode ser cancelado';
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
  FOREACH t IN ARRAY ARRAY['conta_financeira', 'documento_financeiro', 'parcela', 'baixa', 'financeiro_evento']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO gestao_app USING (empresa_id = app_empresa_id() AND eh_membro(empresa_id))', t || '_leitura', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO gestao_app WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id))', t || '_inclusao', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO gestao_app USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id)) WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id))', t || '_alteracao', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- Privilégios mínimos. Nada é apagado; parcelas e eventos só aceitam inclusão.
GRANT SELECT, INSERT, UPDATE ON "conta_financeira", "documento_financeiro", "baixa" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "parcela", "financeiro_evento" TO gestao_app;
