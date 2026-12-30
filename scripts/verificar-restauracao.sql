-- Conferência de um banco restaurado. Rodar como superusuário no banco restaurado e no
-- banco de origem e comparar as saídas: as linhas devem ser idênticas.
--   psql -U postgres -d <banco> -At -f scripts/verificar-restauracao.sql
\pset footer off

-- 1. Quantidade de linhas por tabela.
SELECT 'linhas', t.tablename,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.schemaname, t.tablename), false, true, '')))[1]::text
FROM pg_tables t WHERE t.schemaname = 'public' ORDER BY t.tablename;

-- 2. Donos das tabelas e RLS ligada.
SELECT 'dono_rls', tablename, tableowner, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;

-- 3. Privilégios do papel da aplicação.
SELECT 'privilegio', table_name, string_agg(privilege_type, ',' ORDER BY privilege_type)
FROM information_schema.role_table_grants WHERE grantee = 'gestao_app' AND table_schema = 'public'
GROUP BY table_name ORDER BY table_name;

-- 4. Restrições e chaves estrangeiras validadas, e gatilhos presentes.
SELECT 'restricoes', count(*) FILTER (WHERE convalidated), count(*) FILTER (WHERE NOT convalidated)
FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public';
SELECT 'gatilhos', count(*) FROM pg_trigger tg JOIN pg_class cl ON cl.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
WHERE n.nspname = 'public' AND NOT tg.tgisinternal;
SELECT 'politicas_rls', count(*) FROM pg_policies WHERE schemaname = 'public';
SELECT 'migracoes', count(*) FROM drizzle.__drizzle_migrations;

-- 5. Vínculos: nenhuma linha órfã nas relações principais.
SELECT 'orfaos_membro', count(*) FROM membro m LEFT JOIN empresa e ON e.id = m.empresa_id WHERE e.id IS NULL;
SELECT 'orfaos_parcela', count(*) FROM parcela p LEFT JOIN documento_financeiro d ON d.id = p.documento_id WHERE d.id IS NULL;
SELECT 'orfaos_baixa', count(*) FROM baixa b LEFT JOIN parcela p ON p.id = b.parcela_id WHERE p.id IS NULL;
SELECT 'orfaos_venda', count(*) FROM venda v LEFT JOIN unidade u ON u.id = v.unidade_id WHERE u.id IS NULL;

-- 6. Saldos: conta (saldo inicial + recebido - pago, só baixas válidas).
SELECT 'saldo_conta', c.nome,
       c.saldo_inicial_centavos
       + coalesce((SELECT sum(CASE WHEN d.natureza = 'RECEBER' THEN b.valor_centavos ELSE -b.valor_centavos END)
                   FROM baixa b JOIN documento_financeiro d ON d.id = b.documento_id
                   WHERE b.conta_id = c.id AND b.estornado_em IS NULL), 0)
FROM conta_financeira c ORDER BY c.nome, c.id;

-- 7. Saldos: documentos (principal, baixado válido e saldo).
SELECT 'saldo_documento', d.numero, d.natureza, d.valor_principal_centavos,
       coalesce((SELECT sum(b.valor_centavos) FROM baixa b WHERE b.documento_id = d.id AND b.estornado_em IS NULL), 0),
       d.cancelado_em IS NOT NULL
FROM documento_financeiro d ORDER BY d.empresa_id, d.numero;

-- 8. Vendas confirmadas e medições aprovadas (valores de negócio).
SELECT 'venda', v.numero, v.status, v.valor_negociado_centavos, v.preco_tabela_centavos FROM venda v ORDER BY v.empresa_id, v.numero;
SELECT 'medicao', m.numero, m.status, m.valor_centavos FROM medicao m ORDER BY m.contrato_id, m.numero;
