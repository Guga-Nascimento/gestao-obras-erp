-- Correção de concorrência: etapas e itens em paralelo à aprovação.
--
-- Antes, o gatilho lia a situação do orçamento sem travar a linha. Se uma aprovação estivesse
-- em andamento e ainda não confirmada, o gatilho enxergava RASCUNHO, deixava a alteração
-- passar e ela era gravada em uma revisão que, logo em seguida, ficava aprovada.
--
-- Agora o gatilho lê a situação com FOR SHARE:
--   * se há uma aprovação (ou um salvamento) em andamento na linha do orçamento, a alteração
--     de etapa ou item espera o desfecho e decide pelo estado final, não pelo antigo;
--   * enquanto uma alteração de etapa ou item não termina, a aprovação não consegue travar a
--     linha do orçamento e espera.
-- Várias alterações de conteúdo podem segurar a trava compartilhada ao mesmo tempo; quem
-- salva pela API já segura antes a trava exclusiva da mesma linha, então não há inversão de
-- ordem nem deadlock.

CREATE OR REPLACE FUNCTION orcamento_conteudo_so_em_rascunho() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status status_orcamento;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT status INTO v_status FROM orcamento WHERE id = OLD.orcamento_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'orcamento: revisao aprovada e imutavel';
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT status INTO v_status FROM orcamento WHERE id = NEW.orcamento_id FOR SHARE;
    IF v_status IS DISTINCT FROM 'RASCUNHO' THEN
      RAISE EXCEPTION 'orcamento: revisao aprovada e imutavel';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
