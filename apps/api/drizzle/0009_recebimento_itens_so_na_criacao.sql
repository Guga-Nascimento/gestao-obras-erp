-- Correção de imutabilidade: itens só entram no recebimento na transação que o cria.
--
-- Falha corrigida: recebimento_item aceitava INSERT em um recebimento confirmado em uma
-- transação anterior, desde que o item ainda tivesse saldo. Isso mudava o conteúdo do
-- recebimento original sem atualizar versão, histórico nem conteudo_hash.
--
-- Como funciona agora: cada recebimento grava o identificador da transação que o criou.
-- O gatilho de recebimento_item só aceita a inclusão quando a transação atual é essa mesma.
-- Depois que a criação é confirmada, qualquer transação posterior tem outro identificador e
-- a inclusão é recusada, antes mesmo da conferência de saldo.
--
-- O identificador é o de 64 bits (xid8), que não se repete ao longo da vida do banco.
-- A coluna entra sem valor nos recebimentos já existentes: neles nenhuma inclusão é aceita,
-- que é exatamente o comportamento desejado para registros confirmados. Nenhum dado
-- existente é alterado, e RLS, saldo, estorno e idempotência continuam como estavam.

ALTER TABLE "recebimento" ADD COLUMN "criado_na_transacao" xid8;
--> statement-breakpoint
ALTER TABLE "recebimento" ALTER COLUMN "criado_na_transacao" SET DEFAULT pg_current_xact_id();
--> statement-breakpoint
COMMENT ON COLUMN "recebimento"."criado_na_transacao" IS
  'Transação que criou o recebimento. Itens só podem ser incluídos nela. Controle interno: não é lido pela API.';
--> statement-breakpoint

-- O valor é sempre o da transação corrente: quem insere não escolhe outro.
CREATE FUNCTION recebimento_marca_transacao() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.criado_na_transacao := pg_current_xact_id();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER recebimento_marca_transacao BEFORE INSERT ON "recebimento"
  FOR EACH ROW EXECUTE FUNCTION recebimento_marca_transacao();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION recebimento_item_confere_saldo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cancelado timestamptz;
  v_estornado timestamptz;
  v_transacao xid8;
  v_pedida numeric;
  v_recebida numeric;
BEGIN
  SELECT cancelado_em INTO v_cancelado FROM pedido_compra WHERE id = NEW.pedido_id FOR UPDATE;
  IF v_cancelado IS NOT NULL THEN
    RAISE EXCEPTION 'recebimento: pedido cancelado';
  END IF;

  SELECT estornado_em, criado_na_transacao INTO v_estornado, v_transacao
  FROM recebimento WHERE id = NEW.recebimento_id;
  -- Imutabilidade primeiro: recebimento criado em outra transação já está confirmado.
  IF v_transacao IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'recebimento: confirmado e imutavel; itens so entram na criacao do registro';
  END IF;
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
