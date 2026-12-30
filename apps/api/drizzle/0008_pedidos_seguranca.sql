-- Pedidos de compra e recebimentos: restrições, imutabilidade, saldo, RLS e privilégios.
--
-- Ordem das travas, sempre a mesma: a linha do pedido primeiro. Receber, estornar e cancelar
-- travam o pedido antes de qualquer outra coisa; os gatilhos abaixo fazem o mesmo para quem
-- escrever direto no banco.

ALTER TABLE "pedido_compra" ADD CONSTRAINT "pedido_valores" CHECK (
  "numero" >= 1 AND "frete_centavos" >= 0 AND "desconto_centavos" >= 0 AND "total_materiais_centavos" >= 0
  AND "total_final_centavos" = "total_materiais_centavos" + "frete_centavos" - "desconto_centavos"
  AND "total_final_centavos" >= 0
);
--> statement-breakpoint
-- Cancelamento sempre registra responsável, data e motivo.
ALTER TABLE "pedido_compra" ADD CONSTRAINT "pedido_cancelamento_coerente" CHECK (
  ("cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
  OR ("cancelado_em" IS NOT NULL AND "cancelado_por" IS NOT NULL AND char_length(coalesce("motivo_cancelamento", '')) >= 5)
);
--> statement-breakpoint
ALTER TABLE "pedido_item" ADD CONSTRAINT "pedido_item_valores" CHECK ("ordem" >= 1 AND "quantidade" > 0 AND "preco_unitario_centavos" >= 0);
--> statement-breakpoint
ALTER TABLE "pedido_item" ADD CONSTRAINT "pedido_item_total_exato" CHECK ("total_centavos" = round("quantidade" * "preco_unitario_centavos"));
--> statement-breakpoint
ALTER TABLE "recebimento" ADD CONSTRAINT "recebimento_valores" CHECK ("numero" >= 1 AND char_length("chave_idempotencia") BETWEEN 8 AND 100);
--> statement-breakpoint
-- Estorno sempre registra responsável, data e motivo.
ALTER TABLE "recebimento" ADD CONSTRAINT "recebimento_estorno_coerente" CHECK (
  ("estornado_em" IS NULL AND "estornado_por" IS NULL AND "motivo_estorno" IS NULL)
  OR ("estornado_em" IS NOT NULL AND "estornado_por" IS NOT NULL AND char_length(coalesce("motivo_estorno", '')) >= 5)
);
--> statement-breakpoint
ALTER TABLE "recebimento_item" ADD CONSTRAINT "recebimento_item_quantidade_positiva" CHECK ("quantidade" > 0);
--> statement-breakpoint

-- O pedido só nasce de cotação selecionada.
CREATE FUNCTION pedido_exige_cotacao_selecionada() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status status_cotacao;
BEGIN
  SELECT status INTO v_status FROM cotacao WHERE id = NEW.cotacao_id;
  IF v_status IS DISTINCT FROM 'SELECIONADA' THEN
    RAISE EXCEPTION 'pedido: exige cotacao selecionada';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pedido_exige_cotacao_selecionada BEFORE INSERT ON "pedido_compra"
  FOR EACH ROW EXECUTE FUNCTION pedido_exige_cotacao_selecionada();
--> statement-breakpoint

-- Depois de emitido, o pedido só aceita: avanço de versão e o cancelamento (uma única vez).
-- Vínculos e valores comerciais nunca mudam. Cancelar exige não haver recebimento válido.
CREATE FUNCTION pedido_protege() RETURNS trigger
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
  IF NEW.cancelado_em IS NOT NULL
     AND EXISTS (SELECT 1 FROM recebimento r WHERE r.pedido_id = NEW.id AND r.estornado_em IS NULL) THEN
    RAISE EXCEPTION 'pedido: possui recebimento valido e nao pode ser cancelado';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pedido_protege BEFORE UPDATE ON "pedido_compra"
  FOR EACH ROW EXECUTE FUNCTION pedido_protege();
--> statement-breakpoint

-- Itens do pedido só são incluídos na própria transação da emissão. now() é o instante de
-- início da transação e é o valor gravado em emitido_em; em qualquer transação posterior os
-- dois diferem e a inclusão é recusada. Alterar e apagar não são permitidos ao papel da aplicação.
CREATE FUNCTION pedido_item_so_na_emissao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_emitido timestamptz;
BEGIN
  SELECT emitido_em INTO v_emitido FROM pedido_compra WHERE id = NEW.pedido_id;
  IF v_emitido IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'pedido: itens sao imutaveis apos a emissao';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pedido_item_so_na_emissao BEFORE INSERT ON "pedido_item"
  FOR EACH ROW EXECUTE FUNCTION pedido_item_so_na_emissao();
--> statement-breakpoint

-- Recebimento só entra em pedido não cancelado. Trava o pedido antes de conferir.
CREATE FUNCTION recebimento_exige_pedido_ativo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cancelado timestamptz;
BEGIN
  SELECT cancelado_em INTO v_cancelado FROM pedido_compra WHERE id = NEW.pedido_id FOR UPDATE;
  IF v_cancelado IS NOT NULL THEN
    RAISE EXCEPTION 'recebimento: pedido cancelado';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER recebimento_exige_pedido_ativo BEFORE INSERT ON "recebimento"
  FOR EACH ROW EXECUTE FUNCTION recebimento_exige_pedido_ativo();
--> statement-breakpoint

-- Recebimento confirmado não é editado: a única alteração aceita é o estorno, uma única vez.
CREATE FUNCTION recebimento_protege() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  livres text[] := ARRAY['estornado_por', 'estornado_em', 'motivo_estorno'];
BEGIN
  IF OLD.estornado_em IS NOT NULL THEN
    RAISE EXCEPTION 'recebimento: ja estornado e imutavel';
  END IF;
  IF NEW.estornado_em IS NULL OR (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
    RAISE EXCEPTION 'recebimento: confirmado e imutavel; corrija por estorno';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER recebimento_protege BEFORE UPDATE ON "recebimento"
  FOR EACH ROW EXECUTE FUNCTION recebimento_protege();
--> statement-breakpoint

-- Saldo: a soma dos recebimentos válidos de um item nunca passa da quantidade pedida.
-- O gatilho trava o pedido, então dois recebimentos simultâneos são conferidos um após o outro.
CREATE FUNCTION recebimento_item_confere_saldo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cancelado timestamptz;
  v_estornado timestamptz;
  v_pedida numeric;
  v_recebida numeric;
BEGIN
  SELECT cancelado_em INTO v_cancelado FROM pedido_compra WHERE id = NEW.pedido_id FOR UPDATE;
  IF v_cancelado IS NOT NULL THEN
    RAISE EXCEPTION 'recebimento: pedido cancelado';
  END IF;
  SELECT estornado_em INTO v_estornado FROM recebimento WHERE id = NEW.recebimento_id;
  IF v_estornado IS NOT NULL THEN
    RAISE EXCEPTION 'recebimento: ja estornado e imutavel';
  END IF;

  SELECT quantidade INTO v_pedida FROM pedido_item WHERE id = NEW.pedido_item_id;
  SELECT coalesce(sum(ri.quantidade), 0) INTO v_recebida
  FROM recebimento_item ri
  JOIN recebimento r ON r.id = ri.recebimento_id
  WHERE ri.pedido_item_id = NEW.pedido_item_id AND r.estornado_em IS NULL;

  IF v_recebida + NEW.quantidade > v_pedida THEN
    RAISE EXCEPTION 'recebimento: quantidade acima do saldo do item';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER recebimento_item_confere_saldo BEFORE INSERT ON "recebimento_item"
  FOR EACH ROW EXECUTE FUNCTION recebimento_item_confere_saldo();
--> statement-breakpoint

-- RLS: leitura para membros da empresa do contexto; escrita somente para ADMIN.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pedido_compra', 'pedido_item', 'recebimento', 'recebimento_item', 'pedido_evento']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO gestao_app USING (empresa_id = app_empresa_id() AND eh_membro(empresa_id))', t || '_leitura', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO gestao_app WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id))', t || '_inclusao', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO gestao_app USING (empresa_id = app_empresa_id() AND eh_admin(empresa_id)) WITH CHECK (empresa_id = app_empresa_id() AND eh_admin(empresa_id))', t || '_alteracao', t);
  END LOOP;
END
$$;
--> statement-breakpoint

-- Privilégios mínimos. Nada é apagado. Itens de pedido, itens de recebimento e eventos só
-- aceitam inclusão: depois de gravados, não mudam.
GRANT SELECT, INSERT, UPDATE ON "pedido_compra", "recebimento" TO gestao_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON "pedido_item", "recebimento_item", "pedido_evento" TO gestao_app;
