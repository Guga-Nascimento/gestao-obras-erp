# Regras do sistema

Referência completa das regras de negócio, da operação e das decisões técnicas do Gestão de Obras. A apresentação do projeto está no [README](../README.md).

## Módulos

- **Conta e acesso:** cadastro, confirmação de e-mail, entrada, recuperação de senha.
- **Empresas e equipe:** várias empresas por conta; convites, papéis, revogação.
- **Obras:** cadastro dos dois tipos (`EXECUCAO_CLIENTE` e `EMPREENDIMENTO`, fixo após o
  cadastro), listagem, detalhes e painel com os números reais do banco.
- **Orçamento:** etapas e itens, rascunho, aprovação com responsável e data, revisões.
- **Compras:** fornecedores, solicitações a partir do orçamento aprovado, cotações,
  comparativo e seleção com justificativa.
- **Pedidos:** emissão da cotação selecionada, recebimentos parciais, estorno, cancelamento.
- **Financeiro:** parceiros, contas de banco e caixa, documentos a pagar e a receber com
  parcelas, baixas parciais e estornos, cobrança de pedido, painel por obra e período.
- **Contratos:** contrato de obra de cliente, aditivos com efeito histórico, medições com
  saldo por item, cobrança da medição, cancelamento de rascunhos.
- **Vendas:** unidades, reservas com validade, vendas com documento a receber criado na
  confirmação, acompanhamento do empreendimento.

Interface com a identidade visual V4 (paleta, Nunito e logos oficiais), temas claro e
escuro, conferida em celular, tablet e desktop.

## Equipe e acesso

- **Papéis:** ADMIN cadastra, altera e aprova; MEMBRO consulta. A interface não mostra a
  MEMBRO os controles que ele não pode usar, e a API recusa de qualquer forma (403).
- **Convites:** o ADMIN convida por e-mail, como ADMIN ou MEMBRO. O link tem validade (72 h
  por padrão, `CONVITE_VALIDADE_HORAS`), uso único e só é aceito pela conta do e-mail
  convidado. O banco guarda só o resumo SHA-256 do token. Um novo convite para o mesmo
  e-mail invalida o anterior; convites pendentes podem ser revogados.
- **Último administrador:** a empresa nunca fica sem ADMIN. A conferência é feita com as
  alterações de acesso da empresa enfileiradas e repetida por um gatilho no banco, que
  trava a empresa; duas pessoas rebaixando uma à outra ao mesmo tempo não passam juntas.
- **Revogação:** remover um membro apaga o vínculo; a partir dali toda rota da empresa
  responde a essa pessoa como empresa inexistente, inclusive na sessão já aberta. A conta,
  a senha e as outras empresas dela não mudam. Para voltar, só com novo convite.
- **Limites do administrador:** não há rota para trocar a senha, o e-mail ou ver tokens de
  outra pessoa; as respostas da equipe não trazem senhas, resumos nem tokens.
- **Histórico:** convites, aceites, mudanças de papel e remoções ficam registrados.

## Confirmação de e-mail e recuperação de senha

- Com `EXIGIR_EMAIL_VERIFICADO=true` (padrão da publicação), o cadastro não abre sessão,
  envia um link de confirmação (validade de 24 h) e responde igual para e-mail novo e
  e-mail já cadastrado. Sem confirmar, a entrada é recusada.
- O link de confirmação é de uso único: cada token usado tem o resumo registrado e o
  caminho direto da biblioteca, que aceitaria o mesmo token de novo, fica fechado.
- Recuperação de senha: o pedido responde igual exista ou não a conta; o link vale 1 hora,
  é consumido no uso e a troca encerra as sessões abertas.
- Envio de e-mails (`EMAIL_TRANSPORTE`): `memoria` nos testes da API, `arquivo` no
  desenvolvimento e nos testes de interface (cada mensagem vira um JSON em
  `EMAIL_CAPTURA_DIR`, padrão `.emails/`), `smtp` na publicação. Nenhuma mensagem real é
  enviada fora do modo `smtp`.
- **Para operar na publicação é preciso um provedor SMTP:** `SMTP_HOST`, `SMTP_PORT`
  (587 com STARTTLS ou 465 com TLS e `SMTP_SEGURO=true`), `SMTP_USUARIO`, `SMTP_SENHA` e
  `EMAIL_REMETENTE` com um endereço do domínio, mais SPF, DKIM e DMARC no DNS para as
  mensagens não caírem no spam.

Fora do MVP: juros, multas, adiantamentos, renegociações, transferências entre contas,
integração bancária, fiscal ou contábil, reajustes por índice, retenções, assinatura
eletrônica, distrato com retenção ou reembolso, comissões, coproprietários,
financiamento bancário integrado, permissões por obra e anexos.

## Compras

O processo desta entrega vai da solicitação até a seleção da cotação.

- **Fornecedores** ficam na tabela `parceiro`, com o papel `eh_fornecedor`. Clientes e
  compradores entrarão como novos papéis na mesma tabela. Não são excluídos: ficam
  inativos e deixam de receber novas cotações.
- **Solicitação** pertence à empresa e à obra e aponta para uma revisão aprovada do
  orçamento. Só pode ser criada a partir da revisão vigente. Os itens copiam descrição,
  unidade e preço de referência do orçamento. A referência nunca muda: se outra revisão
  passar a vigente, a tela avisa e mantém os valores originais.
- **Itens** só podem mudar enquanto não houver cotação. Depois disso, título, data e
  observações ainda podem mudar; para trocar itens, cancela-se e cria-se outra.
- **Cotação**: uma por fornecedor, com preço e quantidade por item, prazo, condições de
  pagamento, frete, desconto e observações. Pode ser salva incompleta.
- **Completa** é a cotação que traz todos os itens exatamente nas quantidades da
  solicitação. A comparação usa os inteiros escalados do módulo de cálculo, então 10 e
  10,0000 são iguais. Item ausente, quantidade menor e quantidade maior são pendências:
  a proposta pode ser salva assim, as pendências aparecem no comparativo e a seleção é
  recusada (409). A quantidade ofertada nunca é ajustada automaticamente.
- **Totais**: materiais = soma dos itens; total final = materiais + frete − desconto.
- **Diferença para o orçamento** = total final da cotação − valor de referência da
  solicitação, em centavos exatos. Frete e desconto entram na conta. Positiva significa
  acima do orçado. Fica nula para proposta incompleta. Exemplo: referência R$ 1.000,00,
  materiais R$ 900,00 e frete R$ 300,00 dão diferença de + R$ 200,00.
- **Seleção** exige justificativa e acontece em uma transação, com a solicitação travada:
  a escolhida grava responsável, data, justificativa e os totais escolhidos, sem mudar
  a versão nem os valores da proposta; as demais ficam como não selecionadas; a
  solicitação é encerrada.
- **Depois de selecionada ou cancelada**, nada do processo muda. Além da regra na API,
  gatilhos no banco recusam alterações em solicitação, itens, cotações e itens de cotação.
- **Histórico** em `solicitacao_evento`, que só aceita inclusão. Nenhum registro do
  processo pode ser apagado pela aplicação.
- **Ordem das travas**: solicitação primeiro, cotação depois. Toda alteração do processo
  começa travando a solicitação.

Capturas do comparativo: `docs/capturas/comparativo-cotacoes.png` (propostas completas) e
`docs/capturas/comparativo-pendencias.png` (proposta com pendências).

## Unidades, reservas e vendas

Tela: obra do tipo empreendimento → **Unidades e vendas**. Só ADMIN altera; MEMBRO consulta.

### Unidades

- Existem só em obra `EMPREENDIMENTO` (API e gatilho no banco).
- Identificação única por empreendimento (sem diferenciar maiúsculas), tipo, bloco ou
  quadra opcional, área opcional, preço de tabela em centavos e ativa/inativa.
- Não há exclusão: unidade, reservas, vendas e histórico são preservados.
- A disponibilidade não é gravada, é calculada: **vendida** é ter venda confirmada;
  **reservada** é ter reserva válida; **inativa** é estar fora de comercialização;
  **disponível** é o resto. Por isso não existe unidade "vendida" sem venda.
- Unidade reservada ou vendida não pode ser inativada.

### Reservas

- Interessado é um parceiro com papel de cliente (o cadastro de parceiros existente).
- Registra unidade, interessado, validade (data e hora), responsável e histórico.
- No máximo uma reserva válida por unidade; unidade vendida não é reservada.
- Reserva válida = não cancelada, não convertida e com validade no futuro pelo relógio do
  servidor (`clock_timestamp()`), conferida **depois** da trava da unidade. Vencida a
  validade, ela deixa de impedir reserva ou venda sem nenhuma rotina externa (  nem agendador): nada precisa "rodar" para a unidade voltar a ficar disponível.
- Cancelamento com motivo e versão. A validade não é alterada depois: cancela-se e
  cria-se outra.
- Reserva não gera cobrança nem movimentação financeira.

### Vendas

- Rascunho editável (comprador, valor negociado, entrada e parcelas), com cancelamento
  auditado. O rascunho **não** segura a unidade.
- Entrada e parcelas compõem o mesmo valor negociado. O rascunho pode ser salvo
  incompleto; a confirmação exige a soma exata, em centavos.
- Confirmação, com a unidade travada, confere de novo: unidade ativa e não vendida,
  reserva, comprador ativo, versão e condições comerciais.
- Reserva válida só é convertida em venda para o mesmo comprador. Para outro comprador é
  preciso cancelar a reserva antes (`UNIDADE_RESERVADA_PARA_OUTRO`).
- Uma única venda confirmada por unidade, mesmo com confirmações simultâneas (trava da
  unidade mais índice único parcial no banco).
- A venda confirmada preserva preço de tabela do momento, valor negociado, comprador,
  unidade, responsável e data. Esses dados ficam imutáveis (gatilhos no banco).

### Integração com o financeiro

- Confirmar a venda e criar o documento a receber são uma transação só. O banco confere,
  ao fim da transação, que venda confirmada tem cobrança ativa no valor negociado.
- Entrada e parcelas viram as parcelas do documento. Recebimentos, baixas parciais e
  estornos são os do financeiro: não há controle paralelo de recebimentos.
- A origem (a venda) faz parte do conteúdo comparado na chave de idempotência, só quando
  existe, de modo que os resumos dos documentos antigos não mudam. Reenvio idêntico devolve
  a mesma venda e o mesmo documento, sem repetir parcelas nem eventos; mesma chave com
  outro conteúdo é conflito.
- O reenvio é reconhecido pelo documento já gravado com a mesma chave para a mesma venda.
  A descrição comparada é a persistida: corrigir depois a identificação da unidade (dado
  cadastral) não muda a operação original, e a descrição histórica do documento não é
  reescrita. Emissão, competência, valor, parcelas, comprador e origem seguem comparados.
- O documento de uma venda confirmada não é cancelado sozinho (`DOCUMENTO_DE_VENDA`): o
  caminho é cancelar a venda.

### Cancelamento de venda

- Venda confirmada só é cancelada sem baixa válida, com motivo, versão e responsável. Na
  mesma transação a cobrança é cancelada e a unidade liberada. Venda, parcelas e documento
  ficam no histórico; nenhuma reserva antiga é reativada.
- Com recebimento válido o cancelamento é bloqueado (`VENDA_COM_RECEBIMENTO`).
  Recebimentos legítimos nunca são desfeitos automaticamente.

### Acompanhamento

- Preço de tabela, venda confirmada, documento e recebimento são estágios da mesma receita:
  aparecem lado a lado e não são somados. Rascunhos e vendas canceladas ficam fora.

### Ordem das travas

Chave de idempotência → unidade → venda ou reserva → documento financeiro → conta. O
cancelamento de documento e a baixa travam só o documento e apenas leem a venda.

## Contratos, aditivos e medições

Tela: obra de cliente → **Contrato e medições**. Só ADMIN altera; MEMBRO consulta.

### Contrato

- Existe só em obra `EXECUCAO_CLIENTE`, ligado à empresa, à obra e a um parceiro com
  papel de cliente (vínculos compostos com `empresa_id`).
- Uma obra tem no máximo um contrato aberto (rascunho ou ativo). Contratos cancelados e
  encerrados ficam no histórico e a obra pode receber outro.
- O preço de venda é digitado no contrato. O orçamento de custos é outra referência e
  nunca é copiado para o contrato.
- Rascunho é editável, com versão. A aprovação registra responsável e data e congela
  número, cliente, objeto, datas e itens (gatilhos no banco).
- Situações gravadas: `RASCUNHO`, `ATIVO`, `ENCERRADO`, `CANCELADO`.

### Aditivo

- Rascunho com motivo; a aprovação registra responsável e data. Um rascunho por contrato.
- Aumenta ou reduz a quantidade de itens vigentes e acrescenta itens com preço próprio.
  A quantidade base e os preços aprovados nunca mudam: o vigente é a base mais as
  alterações dos aditivos aprovados.
- Redução abaixo do que já foi medido é recusada (`REDUCAO_ABAIXO_DO_MEDIDO`).
- Aditivo aprovado é imutável; correção se faz com outro aditivo.
- O efeito de cada aditivo no valor do contrato é gravado pelo banco na aprovação
  (`delta_valor_centavos`), contra a quantidade vigente daquele momento, e não é
  recalculado: base mais efeitos dos aprovados é sempre o valor vigente. Ex.: base de
  1,5 × R$ 100,01 = R$ 150,02; +0,5 vale R$ 50,00; outro +0,5 vale R$ 50,01; total
  R$ 250,03, e o primeiro continua mostrando R$ 50,00.
- Rascunho pode ser cancelado (ADMIN, motivo e versão atual). Fica no histórico como
  `CANCELADO`, imutável, fora dos cálculos, e libera a criação de outro aditivo.

### Medição

- Período, itens executados, quantidades e observações. A tela mostra, por item, o
  contratado vigente, o medido antes, a medição atual e o saldo a executar.
- A aprovação trava o contrato, confere de novo versões, aditivos e saldos e recusa com
  409 se algo relevante mudou desde a leitura (`CONTRATO_ALTERADO`). Duas aprovações
  simultâneas não ultrapassam o contratado: a segunda espera a trava e é reconferida.
- Medição aprovada é imutável.
- Rascunho pode ser cancelado (ADMIN, motivo e versão atual). Fica no histórico como
  `CANCELADA`, imutável, sem valor, e não bloqueia o encerramento. Medições aprovadas,
  cobranças e baixas não são tocadas.
- Valor pelo método acumulado: o total medido de cada item é
  `arredondar(quantidade acumulada × preço)` e a medição vale a diferença para o que já
  estava medido. Assim 1,5 × R$ 100,01 medido em três partes de 0,5 soma exatamente
  R$ 150,02, e não R$ 150,03.
- Quantidades aparecem por item, cada uma na sua unidade; só valores em reais são somados.

### Cobrança da medição

- **Gerar documento** é ação explícita na medição aprovada. Cliente, obra, origem e valor
  vêm da medição; na geração confirmam-se só parcelas e vencimentos.
- No máximo um documento ativo por medição (índice único no banco). O reenvio com a mesma
  chave devolve o mesmo documento; a origem faz parte do conteúdo comparado.
- Medição sem valor faturável não gera documento. Lançamentos manuais continuam valendo.
- O contrato mostra quatro medidas distintas, que não são somadas: medido, documentado,
  recebido e saldo a receber (documentado menos recebido).

### Estorno, cancelamento e encerramento

- O estorno da medição é integral, com motivo e responsável. O registro original fica e
  os saldos são recalculados.
- Se a medição tem documento sem baixa válida, ele é cancelado na mesma transação. Com
  baixa válida, o estorno é bloqueado e explicado: pagamentos nunca são desfeitos sozinhos.
- O contrato só é cancelado sem medição aprovada válida e sem documento financeiro ativo.
- O encerramento exige execução integral das quantidades vigentes e nenhuma medição em
  rascunho. Cobranças em aberto continuam acompanhadas no financeiro.

## Financeiro

São registros manuais. O sistema não executa nenhuma operação bancária.

### Quatro medidas que não se somam

A mesma despesa passa por quatro estágios, guardados em tabelas diferentes:

| Estágio | De onde vem |
|---|---|
| Orçamento | itens das revisões vigentes (`orcamento_item`) |
| Compra contratada | total final dos pedidos não cancelados (`pedido_compra`) |
| Despesa documentada | valor principal dos documentos a pagar não cancelados |
| Pagamento | baixas válidas de documentos a pagar |

O pedido realiza parte do orçamento, o documento formaliza o pedido e o pagamento quita o
documento. O painel mostra os quatro lado a lado e nunca os soma. Exemplo: orçamento
R$ 1.000,00, pedido R$ 800,00, documento R$ 800,00 e pagamento R$ 300,00 dão saldo a pagar
de R$ 500,00; a despesa documentada continua R$ 800,00.

### Contas e parceiros

- **Contas** de banco e caixa por empresa, com saldo inicial, data de abertura e
  responsável. O saldo atual é saldo inicial + recebimentos válidos − pagamentos válidos.
- **Saldo inicial** é o ponto de partida, não uma receita: não entra em nenhum fluxo.
- **Conta movimentada** (com qualquer baixa, mesmo estornada) não muda mais o saldo
  inicial nem a data de abertura, na API e por gatilho. Nome, tipo e situação continuam
  editáveis. Contas não são excluídas: ficam inativas.
- **Parceiro** ganhou o papel de cliente (`eh_cliente`). Um parceiro pode ser cliente e
  fornecedor; todo parceiro tem ao menos um papel. Os cadastros existentes continuam
  fornecedores. Documento a pagar exige fornecedor; a receber exige cliente.

### Documentos, parcelas e baixas

- **Documento**: natureza (a pagar ou a receber), parceiro, obra, descrição, emissão,
  competência (mês), valor principal e parcelas com vencimento. Sem obra, é um documento
  da empresa e aparece identificado assim.
- **Parcelas**: a soma é exatamente o valor principal, conferida na API e, no banco, ao
  confirmar a transação. Só entram na transação que cria o documento.
- **Contas a receber** começam por lançamento manual. A ligação com contratos e vendas
  vem nas próximas etapas.
- **Situações calculadas**: do documento (em aberto, parcialmente baixado, quitado) e da
  parcela (em aberto, parcialmente baixada, vencida, quitada) saem das baixas válidas. Só
  o cancelamento é gravado. Vencida é a parcela com saldo e vencimento anterior a hoje.
- **Imutável depois de confirmado**: a correção é cancelar e lançar de novo. O
  cancelamento exige motivo e não haver baixa válida.
- **Baixa** é o pagamento ou recebimento de uma parcela: conta, data, valor, responsável e
  observação. Pode ser parcial. Recusa valor zero, negativo ou acima do saldo da parcela,
  data futura, data anterior à abertura da conta e conta inativa.
- **Uma baixa, um movimento**: a baixa é o próprio movimento da conta, então cada uma
  movimenta a conta exatamente uma vez. Baixa estornada deixa de contar.
- **Estorno** integral, com motivo e responsável. O original permanece marcado como
  estornado; o valor volta ao saldo da parcela e sai do saldo da conta. Não se repete.
- **Idempotência**: documento e baixa levam `chaveIdempotencia`. Reenviar com o mesmo
  conteúdo devolve o que já existe (200); a mesma chave com outro conteúdo é conflito (409).
- **Hoje** é a data no fuso de São Paulo, na API e no banco (`hoje_no_brasil()`).

### Contas a pagar a partir do pedido

- Gerar o documento é uma ação explícita na tela do pedido. Emitir o pedido ou registrar
  um recebimento físico não cria cobrança.
- Fornecedor, obra e referência vêm do pedido, nunca de quem chama a API.
- Cobranças parciais em valor, limitadas ao **saldo a faturar**: a soma dos documentos
  não cancelados nunca passa do total final do pedido. Conferido na API e por gatilho,
  com o pedido travado.
- Frete e desconto já estão no total final do pedido, uma única vez. O documento carrega
  só o seu valor principal: nada é reaplicado.
- O pedido mostra total contratado, documentado e saldo a faturar.
- Pedido com documento ativo não pode ser cancelado. As demais regras de cancelamento
  continuam: sem recebimento válido e com motivo.

### Travas e versões

- Ordem das travas: chave de idempotência → pedido → documento → conta. Gerar cobrança
  trava o pedido; baixar, estornar e cancelar travam o documento; a baixa segura a conta
  em modo compartilhado, para que o saldo inicial não mude no meio.
- **Chave e criação são atômicas**: criar documento (manual ou de pedido) e registrar
  baixa travam primeiro a chave de idempotência da operação. Dois reenvios simultâneos
  nunca consultam a chave ao mesmo tempo: um cria (201) e os demais esperam e recuperam o
  mesmo registro (200). A mesma chave com outro conteúdo, mesmo em outro pedido ou em
  outra parcela, recebe 409 `CHAVE_IDEMPOTENCIA_REUTILIZADA`, e o original é preservado.
- Estorno e cancelamento exigem a versão do documento que a pessoa viu. A baixa não
  exige: duas baixas que cabem no saldo podem entrar juntas.
- Histórico em `financeiro_evento`, que só aceita inclusão. Cobrança e cancelamento de
  documento também entram no histórico do pedido.

### Painel financeiro

Por empresa, obra e período:

- A pagar e a receber em aberto e vencido: saldo pendente das parcelas.
- Pagamentos e recebimentos realizados: baixas válidas.
- Fluxo previsto, por mês de vencimento; fluxo realizado, por mês da baixa.
- Saldos das contas e as quatro medidas acumuladas.

O período filtra vencimentos e datas de baixa. Saldos de contas e medidas acumuladas não
dependem dele.

Capturas: `docs/capturas/painel-financeiro.png` e `docs/capturas/documento-a-pagar.png`.

## Pedidos de compra e recebimentos

O pedido é o compromisso de compra; o recebimento registra a entrega física. Nenhum dos
dois gera cobrança sozinho: o documento a pagar é gerado por ação explícita (ver Financeiro).

- **Emissão**: só a partir de cotação selecionada. O pedido guarda empresa, obra,
  solicitação, revisão do orçamento, cotação e fornecedor, e copia itens, quantidades,
  preços, frete, desconto, total final, prazo e condições da proposta escolhida. Os totais
  são os gravados na seleção, não um novo cálculo.
- **Um pedido por cotação**: garantido por restrição única. Emitir de novo devolve o pedido
  existente (resposta 200), sem criar outro; emissões simultâneas são enfileiradas.
- **Imutável após a emissão**: vínculos e valores comerciais não mudam. Um gatilho recusa
  qualquer alteração além do avanço de versão e do cancelamento; os itens só podem ser
  incluídos na transação da emissão e a aplicação não tem permissão de alterá-los.
- **Situação calculada**: `EMITIDO`, `PARCIALMENTE_RECEBIDO` e `RECEBIDO` não são
  gravados; saem dos recebimentos válidos (função `situacaoDoPedido`). Só o cancelamento
  fica gravado. Não há como marcar um pedido como recebido à mão.
- **Acompanhamento por item**: quantidade pedida, recebida válida e saldo pendente, em
  inteiros escalados (décimos de milésimo).
- **Recebimento**: data, responsável, observações, documento de entrega opcional e
  quantidades por item. Aceita entregas parciais e várias entregas. Recusa quantidade
  zero ou negativa, recebimento vazio, item repetido, item de outro pedido e quantidade
  acima do saldo (409).
- **Idempotência**: cada recebimento leva uma `chaveIdempotencia`. Reenviar a mesma chave
  com o mesmo conteúdo devolve o estado atual (200) sem gravar de novo; a mesma chave com
  conteúdo diferente é conflito (409). A interface gera uma chave por abertura do
  formulário, então clique duplo e nova tentativa não duplicam.
- **Estorno**: recebimento confirmado não é editado nem apagado. A correção é o estorno
  integral do registro, com motivo, responsável e data. O original permanece, marcado como
  estornado, e deixa de contar no saldo. Um registro só pode ser estornado uma vez.
- **Itens do recebimento**: só entram na transação que cria o recebimento. O registro guarda
  o identificador dessa transação (`criado_na_transacao`) e o gatilho recusa qualquer
  inclusão feita depois, mesmo de item válido e com saldo. Assim o conteúdo confirmado não
  muda sem passar por estorno, e versão, histórico e `conteudo_hash` continuam coerentes.
- **Cancelamento**: só quando não há recebimento válido, com motivo. O histórico permanece.
- **Ordem das travas**: a linha do pedido primeiro. Receber, estornar e cancelar travam o
  pedido antes de qualquer conferência; os gatilhos de recebimento fazem o mesmo. O saldo
  é conferido na API e de novo por gatilho no banco.
- **Controle de versão**: estorno e cancelamento exigem a versão do pedido que a pessoa
  viu. O recebimento não exige: dois recebimentos que cabem no saldo podem entrar juntos,
  e quem decide é o saldo conferido sob a trava.
- **Histórico** em `pedido_evento`, que só aceita inclusão. Emissão e cancelamento também
  entram no histórico da solicitação.

Limitação deste MVP: cancelar o pedido não altera a cotação escolhida nem reabre a
solicitação. Uma compra substituta começa em uma nova solicitação.

Preparação para o financeiro: a integração seguinte deve referenciar `pedido_compra.id`
(compromisso) e `recebimento.id` (entrega), que já carregam empresa, obra, fornecedor,
cotação e revisão do orçamento. Os valores ficam em um lugar só: itens e totais do pedido.

Capturas: `docs/capturas/pedido-recebido.png`, `docs/capturas/pedido-estorno.png` e
`docs/capturas/pedidos-lista.png`.

## Orçamento

- Cada revisão é uma linha de `orcamento`: `RASCUNHO`, `APROVADO` (vigente) ou
  `SUBSTITUIDO`. Há no máximo um rascunho e uma vigente por obra, garantidos por
  índices únicos parciais.
- Criar uma revisão copia a vigente para um novo rascunho; a vigente não é tocada.
- Aprovar troca a vigente em uma única transação, com a obra travada: a anterior
  passa a `SUBSTITUIDO` e o rascunho passa a `APROVADO`.
- Revisão aprovada é imutável. Além da regra na API, gatilhos no banco recusam
  qualquer alteração em etapas, itens e na própria revisão.
- Edição concorrente é detectada pelo campo `versao` (resposta 409).
- Ordem das travas, sempre a mesma: primeiro a obra, depois a linha do orçamento.
  Salvar trava a linha do orçamento antes de tocar em etapas e itens; aprovar relê
  a linha com `FOR UPDATE` e repete situação e versão na atualização final. Os
  gatilhos de etapas e itens leem a situação com `FOR SHARE`, então uma alteração
  de conteúdo e uma aprovação nunca se intercalam.
- Permissões: ADMIN cria, edita e aprova; MEMBRO consulta. A regra vale na API e
  nas políticas de RLS. Vale também para criar e editar obras.

### Dinheiro e cálculo

- Dinheiro em centavos inteiros (`bigint`); quantidade com quatro casas (`numeric`).
- No JSON, valores monetários e quantidades são textos: `"15002"` centavos e `"1.5"`.
- O cálculo usa inteiros (`BigInt`), sem ponto flutuante, em
  `packages/contracts/src/dinheiro.ts`, compartilhado por API e interface.
- Total do item = quantidade × preço unitário, arredondado ao centavo com HALF_UP.
  O banco confere com uma restrição CHECK. Exemplo: 1,5 × R$ 100,01 = R$ 150,02.
- Subtotais e total não são gravados: são sempre a soma dos totais dos itens.

## Requisitos

- Node.js 24
- Docker Desktop (ou Docker Engine com Compose)

## Instalação local

```bash
npm install
npm run setup:env
npm run db:up
npm run db:migrate
```

`setup:env` cria o arquivo `.env` com senhas aleatórias. Ele não é versionado e não é
sobrescrito se já existir.

## Uso diário (prévia navegável)

```bash
npm run db:up
npm run dev
```

Abra http://localhost:5173. A API fica em http://127.0.0.1:3333 e é acessada pela
interface em `/api`. No desenvolvimento a confirmação de e-mail não é exigida e as
mensagens (convites, links de senha) ficam em `.emails/`, uma por arquivo.

Para parar o banco sem apagar os dados: `npm run db:down`.

## Verificações

```bash
npm run typecheck
npm run lint
npm run build
npm test
npm run test:e2e
```

- `npm test`: testes da API contra PostgreSQL real, no banco `gestao_obras_test`,
  incluindo permissões, isolamento, concorrência, idempotência e o modo de publicação
  (e-mail confirmado obrigatório) com um servidor SMTP de captura local.
- `npm run test:e2e`: fluxos pela interface no Microsoft Edge, com API e interface
  próprias (portas 3334 e 5174) e o mesmo banco de testes: principal, orçamento,
  compras, pedidos, financeiro, contratos, vendas, equipe e acessos, e a conferência das
  telas principais em celular, tablet e desktop nos temas claro e escuro.

Os testes usam apenas dados fictícios e nunca tocam o banco de desenvolvimento. As
capturas ficam em `test-results/`; `docs/capturas` só muda com
`npm run capturas:atualizar`, quando se decide renovar as imagens da documentação.

## Produção

Resumo; detalhes e evidências em [operacao-producao.md](operacao-producao.md).

- `docker/producao/Dockerfile`: imagem Node 24 (Alpine) com a API empacotada e a interface
  compilada; sem `node_modules`, sem `npm`, sem segredos; roda como `node`; verificação
  de saúde em `/api/saude`. Compila para `linux/amd64` e `linux/arm64`.
- `compose.producao.yaml`: banco (sem porta no host), migração (usa só a senha de
  `gestao_migrator` e termina) e aplicação (usa só a senha de `gestao_app`), contêineres
  só leitura, sem capacidades e com limite de memória. A aplicação escuta só em
  `127.0.0.1`, para o proxy HTTPS.
- Configuração: `.env.producao.example` (copiar para `.env.producao`, não versionado).

```bash
npm run producao:imagem          # ou producao:imagem-arm64
docker compose -f compose.producao.yaml --env-file .env.producao up -d
```

## Backup e restauração

```bash
bash scripts/backup.sh --env-file .env.producao --destino backups
bash scripts/restaurar.sh --env-file .env.producao --arquivo backups/<arquivo>.dump \
  --destino gestao_obras_restaurado --confirmo gestao_obras_restaurado
```

A restauração sempre cria um banco novo e recusa: o banco em uso, bancos do sistema,
banco já existente, nome não repetido em `--confirmo`, projeto Compose de
desenvolvimento e arquivo cujo resumo SHA-256 não confere. `scripts/verificar-restauracao.sql`
compara origem e restaurado (linhas, donos, RLS, privilégios, restrições, vínculos e
saldos). O agendamento diário está em `docker/producao/systemd/`.

## Estrutura

```
apps/api                API Fastify, autenticação, regras e acesso ao banco
apps/api/drizzle        migrações SQL versionadas
apps/web                interface React + Vite
packages/contracts      validações e tipos compartilhados entre API e interface
docker/postgres         papéis do banco no desenvolvimento
docker/producao         imagem, papéis do banco e agendamento de backup de produção
scripts                 ambiente, backup, restauração e capturas
e2e                     testes de interface (Playwright)
docs                    regras do sistema, evidências de operação e capturas
```

## Segurança e isolamento entre empresas

- Dois papéis no banco. `gestao_migrator` é dono das tabelas e só roda migrações.
  `gestao_app` é o usuário da API: não é superusuário, não tem BYPASSRLS e não é dono
  de nenhuma tabela.
- RLS em todas as tabelas de negócio. Cada requisição roda em uma transação com o
  usuário e a empresa no contexto; o banco confere o vínculo, não só o filtro. Ficam
  fora da RLS só as tabelas de identidade da autenticação e a de tokens já usados.
- A API confirma o vínculo do usuário com a empresa antes de qualquer regra. Sem
  vínculo, responde 404, igual a empresa inexistente.
- A aplicação não insere em `empresa` nem em `membro` diretamente: só pelas funções
  `criar_empresa` e `aceitar_convite`.
- Senhas guardadas somente como hash (scrypt, pelo Better Auth). Sessão em cookie
  httpOnly e SameSite=Lax; `Secure` é ligado em produção.
- Alterações só são aceitas quando vêm da origem da interface.
- Registros (logs) sem tokens: a URL de cada requisição, as mensagens e os erros passam por
  `apps/api/src/registros.ts`, que troca por `[REMOVIDO]` o token de `?token=`, de
  `/convite/<token>`, de `/api/convites/<token>`, de `/api/auth/reset-password/<token>` e de
  qualquer valor com formato de token. Cabeçalhos (cookies, autorização, Referer) não são
  registrados. Ficam método, caminho, status, tempo de resposta e identificador da requisição.
- Em produção a API entrega a interface com `X-Frame-Options`, `X-Content-Type-Options`
  e `Referrer-Policy`, sem listar pastas e sem sair da pasta da interface.

## Decisões técnicas

| Decisão | Motivo |
|---|---|
| npm workspaces | pnpm não está instalado na máquina; evita uma instalação global. |
| TypeScript 5.9.3 | A versão 7 ainda não é coberta pelo typescript-eslint em uso. |
| CSS próprio com tokens da marca | Poucas telas; evita uma biblioteca de componentes. |
| Autenticação por `fetch` direto nas rotas do Better Auth | Dispensa o cliente da biblioteca na interface. |
| Empresa e vínculo em tabelas próprias | A autorização por empresa e obra é regra do sistema, não da biblioteca de identidade. |
| Convites próprios, não o plugin de organizações do Better Auth | Os vínculos já existiam com RLS; o plugin criaria um segundo modelo de empresa. |
| Empresa na rota (`/api/empresas/:id/...`) | O escopo fica explícito e é validado em um único ponto. |
| Centavos como texto inteiro no JSON | Exato e sem ambiguidade de separador decimal. |
| Registros aprovados imutáveis, sem exclusão | Correção por estorno, aditivo ou novo registro; o histórico é permanente. |
| Uma imagem servindo API e interface | Um único serviço atrás do proxy, mesma origem para o cookie de sessão. |
| API empacotada com as dependências na imagem | Imagem pequena e sem pacotes de desenvolvimento por engano. |
| Edge no teste de interface | Já está instalado; não baixa outro navegador. |
| Porta 54329 no PostgreSQL de desenvolvimento | Não conflita com outros bancos locais. |

## Pendências conhecidas

- Permissões por obra (hoje a distinção é só ADMIN e MEMBRO, por empresa).
- Descartar um rascunho de orçamento.
- Juros, multas, adiantamentos, renegociações e transferências entre contas.
- Distrato de venda com retenção ou reembolso (hoje: só cancelamento sem recebimento).
- Correção de parcelas por índice, comissões, coproprietários e financiamento bancário.
- Prorrogar a validade de uma reserva (hoje: cancelar e criar outra).
- Listagem de vendas de todos os empreendimentos em uma tela só (hoje: por obra).
- A validade da reserva é digitada no fuso do navegador de quem cadastra.
- Reajuste por índice, retenções e assinatura eletrônica de contratos.
- Estorno parcial de medição; estornar medição de contrato já encerrado (hoje é recusado).
- Após estorno de uma medição intermediária, o valor gravado nas medições seguintes pode
  diferir em 1 centavo do recálculo; o acumulado do item é corrigido na medição seguinte.
- Estorno parcial de baixa e baixa de várias parcelas de uma vez.
- Conciliação bancária, integração fiscal e contábil.
- Estorno parcial de um recebimento (hoje o estorno é do registro inteiro).
- Cancelar pedido com recebimento, devolução ao fornecedor e pedido substituto.
- Cancelar ou reabrir uma solicitação depois da seleção, inclusive após cancelar o pedido.
- Limitar a quantidade solicitada ao saldo do orçamento (hoje não há limite).
- Anexos (proposta do fornecedor, documentos da obra).
- Limite de tentativas de login por conta (hoje vale o limite padrão da biblioteca).
