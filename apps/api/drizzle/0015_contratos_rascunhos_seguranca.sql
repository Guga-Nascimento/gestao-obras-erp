-- Correção da sexta entrega:
--   1. o efeito de cada aditivo no valor do contrato passa a ser gravado na aprovação,
--      pelo próprio banco, e nunca mais é recalculado;
--   2. rascunhos de aditivo e de medição podem ser cancelados, com responsável, data e
--      motivo. Cancelado é imutável, fica no histórico e não entra em nenhum cálculo.
--
-- Os valores novos dos tipos (CANCELADO, CANCELADA) foram criados na migração anterior, que
-- pode rodar na mesma transação desta. Por isso as restrições abaixo comparam a situação
-- como texto: um valor de enum recém-criado não pode ser usado antes do commit.

-- O gatilho antigo recusaria o preenchimento retroativo; ele é recriado logo abaixo.
DROP TRIGGER aditivo_protege ON "aditivo";
--> statement-breakpoint

-- Reconstrução cronológica do efeito dos aditivos já aprovados. Há no máximo um rascunho
-- por contrato, então a ordem de aprovação é a ordem dos números. Para cada alteração, a
-- quantidade "antes" é a do item mais as alterações dos aditivos aprovados ANTERIORES,
-- nunca o saldo vigente de hoje.
UPDATE "aditivo" a SET "delta_valor_centavos" =
  coalesce((SELECT sum(round(ci.quantidade * ci.preco_unitario_centavos))
            FROM contrato_item ci WHERE ci.aditivo_id = a.id), 0)
  + coalesce((
      SELECT sum(round((q.antes + al.delta_quantidade) * ci.preco_unitario_centavos) - round(q.antes * ci.preco_unitario_centavos))
      FROM aditivo_alteracao al
      JOIN contrato_item ci ON ci.id = al.contrato_item_id
      CROSS JOIN LATERAL (
        SELECT ci.quantidade + coalesce((
          SELECT sum(al2.delta_quantidade) FROM aditivo_alteracao al2
          JOIN aditivo a2 ON a2.id = al2.aditivo_id
          WHERE al2.contrato_item_id = ci.id AND a2.status = 'APROVADO' AND a2.numero < a.numero), 0) AS antes
      ) q
      WHERE al.aditivo_id = a.id), 0)
WHERE a.status = 'APROVADO';
--> statement-breakpoint

ALTER TABLE "aditivo" DROP CONSTRAINT "aditivo_situacao_coerente";
--> statement-breakpoint
ALTER TABLE "aditivo" ADD CONSTRAINT "aditivo_situacao_coerente" CHECK (
  "numero" >= 1 AND char_length("motivo") >= 5
  AND (("status" = 'RASCUNHO' AND "aprovado_em" IS NULL AND "aprovado_por" IS NULL AND "delta_valor_centavos" IS NULL
        AND "cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
    OR ("status" = 'APROVADO' AND "aprovado_em" IS NOT NULL AND "aprovado_por" IS NOT NULL AND "delta_valor_centavos" IS NOT NULL
        AND "cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
    OR ("status"::text = 'CANCELADO' AND "aprovado_em" IS NULL AND "aprovado_por" IS NULL AND "delta_valor_centavos" IS NULL
        AND "cancelado_em" IS NOT NULL AND "cancelado_por" IS NOT NULL AND char_length(coalesce("motivo_cancelamento", '')) >= 5))
);
--> statement-breakpoint

ALTER TABLE "medicao" DROP CONSTRAINT "medicao_situacao_coerente";
--> statement-breakpoint
ALTER TABLE "medicao" ADD CONSTRAINT "medicao_situacao_coerente" CHECK (
  "numero" >= 1 AND "periodo_fim" >= "periodo_inicio"
  AND (("status" = 'RASCUNHO' AND "aprovado_em" IS NULL AND "valor_centavos" IS NULL AND "estornado_em" IS NULL
        AND "cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
    OR ("status" = 'APROVADA' AND "aprovado_em" IS NOT NULL AND "aprovado_por" IS NOT NULL AND "valor_centavos" IS NOT NULL
        AND "valor_centavos" >= 0 AND "estornado_em" IS NULL
        AND "cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
    OR ("status" = 'ESTORNADA' AND "aprovado_em" IS NOT NULL AND "valor_centavos" IS NOT NULL AND "estornado_em" IS NOT NULL
        AND "estornado_por" IS NOT NULL AND char_length(coalesce("motivo_estorno", '')) >= 5
        AND "cancelado_em" IS NULL AND "cancelado_por" IS NULL AND "motivo_cancelamento" IS NULL)
    OR ("status"::text = 'CANCELADA' AND "aprovado_em" IS NULL AND "aprovado_por" IS NULL AND "valor_centavos" IS NULL
        AND "estornado_em" IS NULL AND "estornado_por" IS NULL
        AND "cancelado_em" IS NOT NULL AND "cancelado_por" IS NOT NULL AND char_length(coalesce("motivo_cancelamento", '')) >= 5))
);
--> statement-breakpoint

-- Aditivo: só em contrato ativo. Aprovado ou cancelado é imutável. A aprovação recusa
-- redução abaixo do medido e grava o efeito no valor do contrato, calculado contra a
-- quantidade vigente daquele momento. O rascunho só sai para APROVADO ou CANCELADO.
CREATE OR REPLACE FUNCTION aditivo_protege() RETURNS trigger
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
    IF NEW.status <> 'RASCUNHO' THEN
      RAISE EXCEPTION 'aditivo: nasce em rascunho';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'APROVADO' THEN
    RAISE EXCEPTION 'aditivo: aprovado e imutavel';
  END IF;
  IF OLD.status = 'CANCELADO' THEN
    RAISE EXCEPTION 'aditivo: cancelado e imutavel';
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
    -- Efeito histórico: valor depois menos valor antes de cada alteração, mais os itens novos.
    -- Quem chama não escolhe este número; ele fica gravado e não é recalculado.
    NEW.delta_valor_centavos :=
      coalesce((SELECT sum(round(ci.quantidade * ci.preco_unitario_centavos))
                FROM contrato_item ci WHERE ci.aditivo_id = NEW.id), 0)
      + coalesce((
          SELECT sum(round((q.antes + al.delta_quantidade) * ci.preco_unitario_centavos) - round(q.antes * ci.preco_unitario_centavos))
          FROM aditivo_alteracao al
          JOIN contrato_item ci ON ci.id = al.contrato_item_id
          CROSS JOIN LATERAL (SELECT contrato_item_qtd_vigente(ci.id) AS antes) q
          WHERE al.aditivo_id = NEW.id), 0);
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER aditivo_protege BEFORE INSERT OR UPDATE ON "aditivo"
  FOR EACH ROW EXECUTE FUNCTION aditivo_protege();
--> statement-breakpoint

-- Medição: só em contrato ativo. Rascunho pode ser aprovado ou cancelado; aprovada só aceita
-- o estorno integral; estornada e cancelada não mudam mais.
CREATE OR REPLACE FUNCTION medicao_protege() RETURNS trigger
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
    IF NEW.status <> 'RASCUNHO' THEN
      RAISE EXCEPTION 'medicao: nasce em rascunho';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.contrato_id <> OLD.contrato_id OR NEW.numero <> OLD.numero THEN
    RAISE EXCEPTION 'medicao: contrato e numero nao podem ser alterados';
  END IF;
  IF OLD.status = 'ESTORNADA' THEN
    RAISE EXCEPTION 'medicao: estornada e imutavel';
  END IF;
  IF OLD.status = 'CANCELADA' THEN
    RAISE EXCEPTION 'medicao: cancelada e imutavel';
  END IF;

  IF OLD.status = 'APROVADA' THEN
    IF NEW.status NOT IN ('APROVADA', 'ESTORNADA') OR (to_jsonb(NEW) - livres) <> (to_jsonb(OLD) - livres) THEN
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
