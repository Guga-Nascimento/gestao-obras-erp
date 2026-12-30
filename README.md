# Gestão de Obras

ERP para construtoras e incorporadoras. Acompanha a obra do orçamento ao pagamento: compras, pedidos, contratos, medições, vendas de unidades e financeiro no mesmo lugar.

![Painel financeiro com contas a pagar, pagamentos realizados e saldo das contas](docs/capturas/painel-financeiro.png)

*As telas usam dados fictícios. O sistema roda localmente e tem o pacote de produção pronto, mas ainda não está publicado.*

## O que ele resolve

- **Escolher o fornecedor com clareza.** O comprador compara preço, frete, desconto e prazo lado a lado antes de emitir o pedido.
- **Não contar o mesmo gasto duas vezes.** Orçamento, pedido, documento e pagamento são quatro etapas da mesma despesa, e o painel mostra cada uma separada.
- **Medir contratos com histórico.** Aditivos e medições preservam os valores da época e controlam o saldo de cada item.
- **Vender unidades sem conflito.** A reserva tem validade, e duas pessoas não vendem a mesma unidade.

![Comparativo de cotações de dois fornecedores](docs/capturas/comparativo-cotacoes.png)

## Decisões técnicas

| Problema | Solução |
| :--- | :--- |
| Uma empresa não pode ver os dados de outra, mesmo que a API tenha um erro | Row Level Security no PostgreSQL. A API usa um papel sem privilégio de dono, e o banco confere o vínculo do usuário a cada transação. |
| Dois envios iguais ao mesmo tempo não podem gerar duas cobranças | Chave de idempotência com trava no banco. O primeiro envio cria o documento, e o segundo recebe o mesmo. |
| Dinheiro não pode perder centavos | Valores em centavos inteiros, sem ponto flutuante, com regras de arredondamento conferidas também no banco. |
| O histórico não pode ser reescrito | Registros aprovados não mudam. A correção é feita por estorno, aditivo ou nova revisão. |
| O backup precisa funcionar quando for necessário | A restauração cria um banco novo, confere o arquivo por SHA-256 e compara os dados com a origem. |

## Testes

São **230 testes na API**, contra um PostgreSQL real, além de testes de interface com Playwright. Eles cobrem permissões, isolamento entre empresas, concorrência, idempotência e cálculos financeiros.

## Tecnologias

- **Back-end:** Node.js 24, TypeScript, Fastify, Drizzle, Zod e Better Auth
- **Banco:** PostgreSQL 17, com 41 tabelas, Row Level Security e gatilhos
- **Front-end:** React e Vite, com temas claro e escuro e uso no celular
- **Qualidade e operação:** Vitest, Playwright, ESLint e Docker

## Como rodar

Você precisa de Node.js 24 e Docker.

```bash
npm install
npm run setup:env
npm run db:up
npm run db:migrate
npm run dev
```

Abra http://localhost:5173. Para rodar os testes da API, use `npm test`.

## Documentação

- [Regras do sistema](docs/regras-do-sistema.md): regras de negócio, segurança, estrutura e pendências conhecidas
- [Operação em produção](docs/operacao-producao.md): imagem, backup e restauração, com os testes feitos
- [Mais telas](docs/capturas)

## Autor

Gustavo Nascimento: [LinkedIn](https://www.linkedin.com/in/guga-nascimento) | [GitHub](https://github.com/Guga-Nascimento)

Código disponível para consulta e avaliação técnica. Todos os direitos reservados.
