# Pacote de produção, backup e restauração — evidências

Validação local, em 16/11/2026, com dados fictícios e segredos gerados só para o teste
(descartados ao final). O ambiente de desenvolvimento e o seu banco não foram usados.

## Pacote de produção

| Item | Resultado |
|---|---|
| Imagem | `docker/producao/Dockerfile`, Node 24.18.0 (Alpine), em duas etapas |
| Conteúdo da imagem final | API empacotada (7,5 MB com interface e migrações); sem `node_modules`, sem `npm` |
| Usuário | `node` (uid 1000); arquivos da aplicação de propriedade do root, só leitura |
| Segredos | nenhum na imagem; `.env*`, `.git`, `backups`, capturas e testes ficam fora (`.dockerignore`) |
| Saúde | `HEALTHCHECK` na imagem chamando `/api/saude` (que consulta o banco) |
| Compose | `compose.producao.yaml`, projeto `gestao-obras-producao`, separado do desenvolvimento |
| Portas | banco sem porta no host; aplicação só em `127.0.0.1` |
| Contêineres | `read_only`, `cap_drop: ALL`, `no-new-privileges`, `/tmp` em memória, limites de memória |
| Banco | `gestao_migrator` dono das tabelas; a aplicação recebe só a senha de `gestao_app` |

### Arquiteturas

| Plataforma | Compilação | Execução |
|---|---|---|
| `linux/amd64` | sim | sim, 21 de 21 verificações |
| `linux/arm64` | sim, imagem de 60 MB | **sob emulação QEMU** nesta máquina amd64: processo em `arm64`, 21 de 21 verificações. Não executada em hardware ARM real |

### Teste de fumaça (21 verificações, nas duas arquiteturas)
Saúde e banco; interface compilada e rotas internas; cabeçalhos de segurança; 404 em JSON
para API inexistente; caminho com `../` não lê arquivos fora da interface; alteração sem a
origem da interface recusada; cadastro sem sessão antes de confirmar o e-mail; entrada sem
confirmação recusada; link de confirmação capturado, aceito uma vez e recusado na segunda;
cookie de sessão `__Secure-`; empresa e obra criadas; `gestao_app` sem superusuário e sem
BYPASSRLS; todas as tabelas de `gestao_migrator`; `gestao_app` sem contexto não vê nenhuma
obra; RLS ligada em toda tabela de negócio; 20 migrações registradas.

## Backup e restauração

Comandos (na pasta do projeto, com a configuração de produção):
```bash
bash scripts/backup.sh --env-file .env.producao --destino backups
bash scripts/restaurar.sh --env-file .env.producao --arquivo backups/gestao_obras-<data>.dump \
  --destino gestao_obras_restaurado --confirmo gestao_obras_restaurado
psql -U postgres -d <banco> -At -f scripts/verificar-restauracao.sql
```

Dados fictícios carregados pela API antes do backup: obra de cliente com contrato, medição,
documento a receber e recebimento parcial; empreendimento com duas unidades, venda confirmada
e entrada recebida; conta a pagar com pagamento, estorno e novo pagamento.

| Trava da restauração | Resultado |
|---|---|
| destino igual ao banco em uso | recusado (código 3) |
| nome não repetido em `--confirmo` | recusado |
| banco do sistema (`postgres`) | recusado |
| projeto Compose de desenvolvimento | recusado |
| arquivo adulterado (1 byte a mais) | recusado: resumo SHA-256 não confere |
| `.sha256` ausente | recusado |
| destino já existente | recusado: só cria banco novo |
| restauração válida em banco separado | concluída; banco em uso intacto |

Defeito encontrado e corrigido durante a demonstração: a primeira versão conferia o resumo
com `sha256sum --check`, que valida o arquivo citado dentro do `.sha256`, e não o arquivo
informado. Um arquivo adulterado com o `.sha256` do original passava. A conferência passou a
calcular o resumo do próprio arquivo informado; o teste foi repetido e recusou.

Conferência entre o banco de origem e o restaurado (`scripts/verificar-restauracao.sql`):
137 linhas idênticas, sem nenhuma diferença.

| Conferido | Resultado no restaurado |
|---|---|
| tabelas | 41, todas de `gestao_migrator`, contagens iguais às da origem |
| restrições | 267 validadas, 0 pendentes |
| gatilhos / políticas RLS / migrações | 38 / 125 / 20 |
| vínculos órfãos (membro, parcela, baixa, venda) | 0 |
| saldo da conta | R$ 1.084.500,01, igual à origem e ao calculado pela API |
| venda e medição | valores negociado, de tabela e medido iguais à origem |
| `gestao_app` sem contexto | 0 obras visíveis |
| `gestao_app` como dona da empresa | 2 obras visíveis |
| `gestao_app` com a empresa forjada | 0 obras visíveis |
| `gestao_app` pode apagar unidade | não |

Os papéis do PostgreSQL não vão no arquivo de backup: eles são criados pelo
`docker/producao/initdb` na criação do volume. A restauração confere que existem antes de
começar.
